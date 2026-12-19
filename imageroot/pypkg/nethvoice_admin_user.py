#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""The NethVoice administrator: the user of the user domain who is the
superadmin of the new administration interface (/pbx). The interface exists
only while an administrator is set."""

import json
import re
import subprocess
import sys

ADMIN_USER_VARIABLE = "NETHVOICE_ADMIN_USER"

# Names an administrator can have. Two-factor authentication is mandatory for
# the administrator, so the name must be one the two-factor service can store:
# the same rule as adminNameAllowed() in
# freepbx/var/www/html/freepbx/rest/lib/libAdminStore.php (keep them aligned).
ADMIN_USER_PATTERN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,189}')
ADMIN_USER_RESERVED = ('admin', 'guest', 'krbtgt', 'ldapservice')
ADMIN_USER_RESERVED_PREFIX = 'support-'


def name_allowed(username):
    """True when username can be the NethVoice administrator."""
    lower = username.lower()
    return (ADMIN_USER_PATTERN.fullmatch(username) is not None and '..' not in username
            and lower not in ADMIN_USER_RESERVED and not lower.startswith(ADMIN_USER_RESERVED_PREFIX))


class AdminUserError(Exception):
    def __init__(self, error, value):
        super().__init__(error)
        self.error = error
        self.value = value

    def validation(self):
        return [{'field': 'admin_user', 'parameter': 'admin_user', 'value': self.value, 'error': self.error}]


def find_user(domain, username):
    """Return the username as the directory stores it, or None when the
    domain has no such (visible) user. Works for internal and external
    domains of any schema."""
    from agent.ldapproxy import Ldapproxy
    from agent.ldapclient import Ldapclient, LdapclientEntryNotFound

    domparams = Ldapproxy().get_domain(domain)
    if not domparams:
        return None
    try:
        return Ldapclient.factory(**domparams).get_user(username)['user']
    except LdapclientEntryNotFound:
        return None


def validate(domain, username, find_user=find_user):
    """Return username as the directory of domain stores it. Raise
    AdminUserError when it cannot be the NethVoice administrator."""
    username = (username or '').strip()
    if not username:
        raise AdminUserError('admin_user_required', '')
    if not name_allowed(username):
        raise AdminUserError('admin_user_invalid', username)
    found = find_user(domain, username)
    if not found:
        raise AdminUserError('admin_user_not_found', username)
    # the directory may store another case or form of the name
    if not name_allowed(found):
        raise AdminUserError('admin_user_invalid', username)
    return found


def resolve(request, environ, find_user=find_user):
    """Return the administrator to store for a configure-module request: a
    username, '' to clear it, or None to keep the current one. Raise
    AdminUserError when the request is not acceptable.

    environ is the module environment before the request is applied: it
    holds the current administrator and the current user domain."""
    current = environ.get(ADMIN_USER_VARIABLE, '')
    current_domain = environ.get('USER_DOMAIN', '')
    domain = request.get('user_domain', '')
    # an administrator of another domain is meaningless: a new domain
    # clears it, unless the request chooses one of the new domain
    domain_changed = bool(current_domain) and domain != current_domain

    username = (request.get('admin_user') or '').strip()
    if not username:
        if current and domain_changed:
            return ''
        if 'admin_user' not in request:
            # the Settings page and older API clients do not send the field
            return None
        # the administrator can be changed, never removed
        if current:
            raise AdminUserError('admin_user_required', '')
        return ''

    return validate(domain, username, find_user)


# The running freepbx container reads NETHVOICE_ADMIN_USER only when it
# starts, and FreePBX restarts to apply a change only when there are no active
# calls (up to 3 hours later). Until then the administrator of the running
# container keeps its powers: adminRevoke.php takes them away at once.
REVOKE_SCRIPT = '/var/www/html/freepbx/rest/lib/adminRevoke.php'
REVOKE_COMMAND = ['podman', 'exec', 'freepbx', '/usr/sbin/runuser', '-u', 'asterisk', '--', 'php', REVOKE_SCRIPT]
# pbx-admins volume, mounted on /var/lib/nethvoice/admins in freepbx
ADMINS_VOLUME = 'pbx-admins'
REVOKED_MARKER = 'revoked-administrator.json'
# Second factors of the administration interface, encrypted with
# NETHVOICE_ADMIN_TWO_FACTOR_KEY (passwords.env)
TWO_FACTOR_FILE = 'two-factor.json'


class RevokeError(Exception):
    """The previous administrator could not be revoked: the error is a
    stable code for the UI, the message is for the log."""

    def __init__(self, error, message):
        super().__init__(message)
        self.error = error


def running_administrator(run=None, timeout=10):
    """NETHVOICE_ADMIN_USER of the running freepbx container ('' when it
    has none), or None when the container is not running. Raise RevokeError
    when the container runs but cannot be asked."""
    run = run or subprocess.run
    try:
        inspect = run(['podman', 'container', 'inspect', '--format', '{{.State.Running}}', 'freepbx'],
                      stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as error:
        raise RevokeError('freepbx_unreachable', f'Cannot inspect the freepbx container: {error}')
    if inspect.returncode != 0 or inspect.stdout.strip() != 'true':
        return None
    return applied_administrator(run, timeout, strict=True)


def applied_administrator(run=None, timeout=3, strict=False):
    """NETHVOICE_ADMIN_USER of the running freepbx container, None when it
    cannot be read (not running, podman fails or is slow). With strict, raise
    RevokeError instead of returning None."""
    run = run or subprocess.run
    try:
        result = run(['podman', 'exec', 'freepbx', 'sh', '-c', 'printf %s "${NETHVOICE_ADMIN_USER:-}"'],
                     stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as error:
        if strict:
            raise RevokeError('freepbx_unreachable', f'Cannot read the administrator of the running FreePBX: {error}')
        return None
    if result.returncode != 0:
        if strict:
            raise RevokeError('freepbx_unreachable', 'Cannot read the administrator of the running FreePBX: '
                              + (result.stderr or '').strip())
        return None
    return result.stdout.strip()


# systemctl is-active states of a unit that runs, or is stopping or starting
# within a restart
FREEPBX_RUNNING_STATES = ('active', 'reloading', 'activating', 'deactivating')


def freepbx_running(run=None, timeout=3):
    """True when the freepbx service runs (also while it restarts), False
    when it is stopped or failed, or when systemctl cannot tell."""
    run = run or subprocess.run
    try:
        result = run(['systemctl', '--user', 'is-active', 'freepbx.service'],
                     stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return False
    return result.stdout.strip() in FREEPBX_RUNNING_STATES


def _revoke(argument, run):
    result = run(REVOKE_COMMAND + [argument], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
    return result.returncode, ((result.stderr or '') + (result.stdout or '')).strip()


def _clear_stopped_marker(new, run):
    """freepbx is not running: the next start reads new. A revoked-administrator
    marker that names new would lock it out (the PHP side clears a marker only
    when NETHVOICE_ADMIN_USER names someone else): remove it from the volume.
    A marker that cannot be read is left alone, the PHP side treats it as a
    revocation and adminRevoke.php --clear removes it."""
    volume = run(['podman', 'volume', 'inspect', '--format', '{{.Mountpoint}}', ADMINS_VOLUME],
                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    if volume.returncode != 0 or not volume.stdout.strip():
        return  # no volume yet: no marker
    marker = volume.stdout.strip() + '/' + REVOKED_MARKER
    # the volume belongs to the asterisk user of the container: read it in
    # the user namespace of the module
    read = run(['podman', 'unshare', 'cat', marker], stdin=subprocess.DEVNULL, capture_output=True, text=True,
               timeout=30)
    if read.returncode != 0:
        return  # no marker
    try:
        username = json.loads(read.stdout).get('username')
    except (ValueError, AttributeError):
        return
    if not isinstance(username, str) or username.lower() != new.lower():
        return
    removed = run(['podman', 'unshare', 'rm', '-f', marker], stdin=subprocess.DEVNULL, capture_output=True,
                  text=True, timeout=30)
    if removed.returncode != 0:
        raise RevokeError('marker_not_cleared', f'Cannot remove the revoked administrator marker of {username}: '
                          + (removed.stderr or '').strip())


def remove_two_factor_file(run=None):
    """Remove the second factors of the administration interface from the
    pbx-admins volume, for a clone (its NETHVOICE_ADMIN_TWO_FACTOR_KEY is a new
    one): the administrators enroll again at their next sign-in. Raise
    RuntimeError when the file stays."""
    run = run or subprocess.run
    volume = run(['podman', 'volume', 'inspect', '--format', '{{.Mountpoint}}', ADMINS_VOLUME],
                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    if volume.returncode != 0 or not volume.stdout.strip():
        return  # no volume: no file
    # the volume belongs to the asterisk user of the container
    removed = run(['podman', 'unshare', 'rm', '-f', volume.stdout.strip() + '/' + TWO_FACTOR_FILE],
                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    if removed.returncode != 0:
        raise RuntimeError('Cannot remove the second factors of the administrators from the clone: '
                           + (removed.stderr or '').strip())


def revoke_previous(new, run=None):
    """Prepare the change of NETHVOICE_ADMIN_USER to new ('' clears it),
    before it is stored. Return a message for the log, raise RevokeError.

    The previous administrator is the one of the running container: it has
    the superadmin powers until the restart. A configured value that was
    never applied gave no powers and is not touched (it may be a limited
    administrator with its own grants).

    - running A, new B or '': A is revoked; adminRevoke.php writes the marker
      A, nobody is the administrator until the restart, then the marker is
      removed by itself (NETHVOICE_ADMIN_USER names B) or stays harmless ('').
    - running A, new A (A -> B -> A before the restart): the marker A written
      for B must not lock A out: --clear.
    - running '' (after a user domain change), new X: a marker left from the
      previous domain may name X: --clear (nobody is administrator anyway).
    - not running: nothing to revoke; a marker naming new is removed from
      the volume (see _clear_stopped_marker)."""
    run = run or subprocess.run
    running = running_administrator(run)
    if running is None:
        if new:
            _clear_stopped_marker(new, run)
        return 'FreePBX is not running: nothing to revoke'
    if running and running.lower() != new.lower():
        code, output = _revoke(running, run)
        if code == 0:
            return f'The previous NethVoice administrator {running} is revoked: {output}'
        if code == 3:
            raise RevokeError('previous_admin_not_revoked',
                              f'The sessions of {running} ended, but the marker that keeps it out until FreePBX '
                              f'restarts was not written ({output})')
        raise RevokeError('previous_admin_not_revoked', f'Cannot revoke {running} (exit code {code}): {output}')
    if new:
        code, output = _revoke('--clear', run)
        if code != 0:
            raise RevokeError('marker_not_cleared',
                              f'Cannot remove the revoked administrator marker (exit code {code}): {output}')
        return f'{new} is the NethVoice administrator again: {output}'
    return 'No NethVoice administrator to revoke'


def store(admin_user, environ, agent, run=None):
    """Store admin_user (from resolve() or validate(); None keeps the
    current one), revoking the previous administrator first. Return False
    when the revocation failed: nothing is stored, the error is printed on
    stderr and its code on stdout ({"error": code}, read by the UI)."""
    current = environ.get(ADMIN_USER_VARIABLE, '')
    if admin_user is None or admin_user == current:
        return True
    try:
        print(revoke_previous(admin_user, run), file=sys.stderr)
    except (RevokeError, OSError, subprocess.SubprocessError) as error:
        print(agent.SD_ERR + str(error), file=sys.stderr)
        print(agent.SD_ERR + 'The NethVoice administrator is not changed: check that FreePBX is running and '
              'try again', file=sys.stderr)
        json.dump({'error': getattr(error, 'error', 'previous_admin_not_revoked')}, fp=sys.stdout)
        return False
    if admin_user:
        agent.set_env(ADMIN_USER_VARIABLE, admin_user)
    else:
        print(f"The user domain changed: the NethVoice administrator {current} is cleared", file=sys.stderr)
        agent.unset_env(ADMIN_USER_VARIABLE)
    return True
