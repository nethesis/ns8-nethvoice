//
// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: GPL-3.0-or-later
//

// Labels of the user domains of list-user-domains, shared by the first
// configuration wizard and the Settings page.

// "Internal OpenLDAP", "Internal Samba", "External LDAP", or "" when unknown
export function userDomainType(domain, t) {
  if (domain.location == "internal") {
    if (domain.schema == "rfc2307") {
      return t("welcome.internal_openldap");
    } else if (domain.schema == "ad") {
      return t("welcome.internal_samba");
    }
    return "";
  }
  return t("welcome.external_ldap");
}

// e.g. "example.org - Internal OpenLDAP"
export function userDomainLabel(domain, t) {
  const type = userDomainType(domain, t);
  return type ? `${domain.name} - ${type}` : domain.name;
}
