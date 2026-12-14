<?php namespace Tancredi\Entity;

/*
 * Copyright (C) 2020 Nethesis S.r.l.
 * http://www.nethesis.it - nethserver@nethesis.it
 *
 * This script is part of NethServer.
 *
 * NethServer is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License,
 * or any later version.
 *
 * NethServer is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with NethServer.  If not, see COPYING.
 */

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Psr7\Response;

class NethVoiceAuth implements MiddlewareInterface
{
    private const SUPERADMIN_FIELDS = ['ldap_password', 'tok1', 'tok2', 'provisioning_url1', 'provisioning_url2'];
    private const PHONES_FIELDS = ['adminpw', 'userpw', 'door_rtsp_password', 'door_dtmf_code', 'door_dtmf_code_2'];
    private const SUPERADMIN_WRITE_FIELDS = ['hostname', 'lcd_logo_url', 'ldap_server', 'ldap_port', 'ldap_tls', 'provisioning_url_scheme'];
    private const SUPERADMIN_WRITE_PATTERN = '/^outbound_proxy2?_\d+$/D';
    private const USERS_READABLE_PATHS = ['/phones', '/models', '/defaults', '/macvendors'];
    private const SUPERADMIN_WRITE_PATHS = '#^/templates(/|$)#';
    private const UPLOAD_PATHS = '#^/(backgrounds|firmware|ringtones|screensavers)$#D';
    // Same rule as the REST API (libSections.php): the session ends after ADMIN_KEY_IDLE seconds without
    // requests and, in any case, ADMIN_KEY_LIFETIME seconds after the sign-in.
    private const ADMIN_KEY_LIFETIME = 1209600;
    private const ADMIN_KEY_IDLE = 604800;

    private $config;

    /**
     * @throws \RuntimeException
     */
    public function __construct($config)
    {
        if ( ! is_array($config)
            || ! $config['secret']
            || ! $config['static_token']
            ) {
            throw new \RuntimeException('Bad NethVoiceAuth configuration', 1574245361);
        }
        $this->config = $config;
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        if ($request->getMethod() === 'OPTIONS') {
            return $handler->handle($request);
        } elseif ($request->hasHeader('Authentication')) {
            if($request->getHeaderLine('Authentication') === ('static ' . $this->config['static_token'])
                && ($request->getHeaderLine('HTTP_HOST') === '127.0.0.1' || $request->getHeaderLine('HTTP_HOST') === 'localhost')
            ) {
                // Local autentication for NethCTI success
                return $handler->handle($request);
            } else {
                return $this->createForbiddenResponse();
            }
        } elseif ($request->hasHeader('Secretkey') && $request->hasHeader('User')) {
            $user = $this->findUser($request->getHeaderLine('User'));

            if (!empty($user) && self::isPhonesAdministrator($user[0]['sections'] ?? '') && self::isAllowedAccount($user[0])) {
                $password_sha1 = $user[0]['password_sha1'];
                $username = $user[0]['username'];

                if (isset($username, $password_sha1) && hash_equals(sha1($username . $password_sha1 . $this->config['secret']), $request->getHeaderLine('Secretkey'))
                    && !self::isExpiredDomainAdministrator($user[0], time())) {
                    $sections = $user[0]['sections'] ?? '';
                    if (self::isSuperAdministrator($sections)) {
                        return $handler->handle($request);
                    }
                    if (!self::sectionMayRequest($sections, $request->getMethod(), $request->getUri()->getPath())) {
                        return $this->createForbiddenResponse('Missing permission for this resource');
                    }
                    // The fields are checked on the body the handlers will read: the middleware parses it
                    // once, with the parsers of the Slim body parsing middleware, and hands it over.
                    $checked = self::withCheckedBody($request);
                    if ($checked === null) {
                        return $this->createUnsupportedMediaTypeResponse();
                    }
                    $hidden = self::hiddenFields($sections);
                    if (self::refusedFields(self::requestFields($checked, $request), $hidden)) {
                        return $this->createForbiddenResponse('Missing permission for this field');
                    }

                    return self::withoutFields($handler->handle($checked), $hidden);
                }
            }

            return $this->createForbiddenResponse();
        } elseif ($request->getUri()->getPath() === 'macvendors') {
            return $handler->handle($request);
        } else {
            return $this->createForbiddenResponse('Invalid NethVoiceAuth authentication headers');
        }
    }

    protected function findUser(string $username): array
    {
        $dbh = new \PDO(
            'mysql:dbname=asterisk;host='.($this->config['auth_nethvoice_dbhost'] ?? 'localhost').';port='.($this->config['auth_nethvoice_dbport'] ?? '3306'),
            ($this->config['auth_nethvoice_dbuser'] ?? 'tancredi'),
            $this->config['auth_nethvoice_dbpass']
        );
        $stmt = $dbh->prepare("SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at, d.key_used_at AS nethvoice_key_used_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?");
        $stmt->execute(array($username));

        return $stmt->fetchAll();
    }

    public static function isExpiredDomainAdministrator(array $user, int $now): bool
    {
        if (($user['nethvoice_managed'] ?? null) === null) {
            return false;
        }
        $issued = self::adminKeyTime($user['nethvoice_key_issued_at'] ?? null);
        if ($issued === false || $now - $issued >= self::ADMIN_KEY_LIFETIME) {
            return true;
        }
        $used = self::adminKeyTime($user['nethvoice_key_used_at'] ?? null);

        return $now - ($used === false ? $issued : max($issued, $used)) >= self::ADMIN_KEY_IDLE;
    }

    private static function adminKeyTime($value)
    {
        return is_string($value) && $value !== '' ? strtotime($value . ' UTC') : false;
    }

    public static function isAllowedAccount(array $user): bool
    {
        return ($user['nethvoice_managed'] ?? null) !== null || self::isSuperAdministrator($user['sections'] ?? '');
    }

    public static function isPhonesAdministrator($sections): bool
    {
        $entries = self::sectionEntries($sections);
        if (in_array('*', $entries, true)) {
            return true;
        }

        return (bool) array_intersect(['nethvoice:superadmin', 'nethvoice:phones', 'nethvoice:users', 'nethvoice:phones:read', 'nethvoice:users:read'], $entries);
    }

    public static function isSuperAdministrator($sections): bool
    {
        return (bool) array_intersect(['*', 'nethvoice:superadmin'], self::sectionEntries($sections));
    }

    public static function sectionMayRequest($sections, string $method, string $path): bool
    {
        $method = strtoupper($method);
        $resource = self::resourcePath($path);
        $entries = self::sectionEntries($sections);
        $reads = in_array($method, ['GET', 'HEAD', 'OPTIONS'], true);
        if (in_array('nethvoice:phones', $entries, true)) {
            return $reads
                || (!preg_match('#^/phones/[^/]+/tok1$#', $resource)
                    && !preg_match(self::SUPERADMIN_WRITE_PATHS, $resource)
                    && !preg_match('#/\.\.?(/|$)#', $resource));
        }
        if (in_array('nethvoice:phones:read', $entries, true)) {
            return $reads;
        }

        return $reads && in_array($resource, self::USERS_READABLE_PATHS, true);
    }

    private static function resourcePath(string $path): string
    {
        $path = rtrim(preg_replace('#/+#', '/', rawurldecode($path)), '/');

        return preg_match('#^.*?/api/v1(/.*)?$#D', $path, $matches) ? ($matches[1] ?? '') : $path;
    }

    public static function refusedFields(array $fields, array $hidden): array
    {
        // Variable names are compared without case and surrounding blanks: a variant is refused
        // rather than stored next to the protected variable.
        return array_values(array_filter($fields, function ($field) use ($hidden) {
            $name = strtolower(trim((string) $field));

            return in_array($name, $hidden, true)
                || in_array($name, self::SUPERADMIN_WRITE_FIELDS, true)
                || preg_match(self::SUPERADMIN_WRITE_PATTERN, $name) === 1;
        }));
    }

    /**
     * The request of a non-superadmin with its body parsed as the handlers will read it, or null
     * when a write carries a body of another media type. Writes accept only application/json and
     * application/x-www-form-urlencoded (optional charset=utf-8), multipart/form-data only for
     * the file uploads, and no Content-Type only with an empty body.
     */
    public static function withCheckedBody(ServerRequestInterface $request): ?ServerRequestInterface
    {
        $method = strtoupper($request->getMethod());
        $types = $request->getHeader('Content-Type');
        $contents = self::bodyContents($request);
        if (in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
            $type = self::mediaType($types[0] ?? '');
            $parsed = $type === null ? null : self::parseBody($type, $contents);

            return $parsed === null ? $request : $request->withParsedBody($parsed);
        }
        if (count($types) > 1) {
            return null;
        }
        $header = trim((string) ($types[0] ?? ''));
        if ($header === '') {
            return $contents === '' && empty($request->getParsedBody()) && !$request->getUploadedFiles() ? $request : null;
        }
        $type = self::mediaType($header);
        if ($type === 'multipart/form-data') {
            // PHP consumes a multipart body: only the uploads read it, and only their files.
            return $method === 'POST' && preg_match(self::UPLOAD_PATHS, self::resourcePath($request->getUri()->getPath())) ? $request : null;
        }
        if (!in_array($type, ['application/json', 'application/x-www-form-urlencoded'], true) || !self::onlyUtf8Charset($header)) {
            return null;
        }

        return $request->withParsedBody(self::parseBody($type, $contents));
    }

    private static function mediaType(string $header): ?string
    {
        $type = strtolower(trim(explode(';', $header)[0]));

        return $type === '' ? null : $type;
    }

    private static function onlyUtf8Charset(string $header): bool
    {
        $parameters = array_slice(explode(';', $header), 1);
        foreach ($parameters as $parameter) {
            if (trim($parameter) === '') {
                continue;
            }
            if (!preg_match('/^\s*charset\s*=\s*"?utf-8"?\s*$/iD', $parameter)) {
                return false;
            }
        }

        return true;
    }

    // The parsers of Slim\Middleware\BodyParsingMiddleware for the two accepted media types.
    private static function parseBody(string $type, string $contents)
    {
        if ($type === 'application/x-www-form-urlencoded') {
            $before = strstr($contents, "\0", true);
            parse_str($before === false ? $contents : $before, $data);

            return $data;
        }
        if ($type === 'application/json') {
            $data = json_decode($contents, true);

            return is_array($data) ? $data : null;
        }

        return null;
    }

    private static function bodyContents(ServerRequestInterface $request): string
    {
        $stream = $request->getBody();
        if ($stream->isSeekable()) {
            $stream->rewind();
        }
        $contents = (string) $stream;
        if ($stream->isSeekable()) {
            $stream->rewind();
        }

        return $contents;
    }

    public static function hiddenFields($sections): array
    {
        if (in_array('nethvoice:phones', self::sectionEntries($sections), true)) {
            return self::SUPERADMIN_FIELDS;
        }

        return array_merge(self::SUPERADMIN_FIELDS, self::PHONES_FIELDS);
    }

    /**
     * Every key, at any depth, of the parsed body and of the query string of the request (after
     * withCheckedBody()), and of the body parsed before it when given.
     */
    public static function requestFields(ServerRequestInterface $request, ?ServerRequestInterface $original = null): array
    {
        $bodies = [$request->getParsedBody(), $request->getQueryParams()];
        if ($original !== null) {
            $bodies[] = $original->getParsedBody();
        }
        $fields = [];
        foreach ($bodies as $body) {
            self::collectFields($body, $fields);
        }

        return array_keys($fields);
    }

    private static function collectFields($data, array &$fields): void
    {
        if (is_object($data)) {
            $data = get_object_vars($data);
        }
        if (!is_array($data)) {
            return;
        }
        foreach ($data as $key => $value) {
            $fields[(string) $key] = true;
            self::collectFields($value, $fields);
        }
    }

    public static function withoutFields(ResponseInterface $response, array $hidden): ResponseInterface
    {
        $contents = (string) $response->getBody();
        if ($contents === '') {
            return $response;
        }
        $data = json_decode($contents);
        if (json_last_error() !== JSON_ERROR_NONE) {
            return $response;
        }
        $flags = defined('JSON_FLAGS') ? JSON_FLAGS : (JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        return $response
            ->withoutHeader('Content-Length')
            ->withBody((new StreamFactory())->createStream(json_encode(self::stripFields($data, $hidden), $flags)));
    }

    private static function stripFields($data, array $hidden)
    {
        if (is_array($data)) {
            foreach ($data as $key => $value) {
                $data[$key] = self::stripFields($value, $hidden);
            }
        } elseif (is_object($data)) {
            foreach (get_object_vars($data) as $key => $value) {
                if (str_starts_with((string) $key, 'account_password_') || in_array((string) $key, $hidden, true)) {
                    unset($data->$key);
                } else {
                    $data->$key = self::stripFields($value, $hidden);
                }
            }
        }

        return $data;
    }

    private static function sectionEntries($sections): array
    {
        return array_map('trim', explode(';', (string) $sections));
    }

    private function createUnsupportedMediaTypeResponse(): ResponseInterface
    {
        $response = new Response();
        $response->getBody()->write(json_encode([
            'type' => 'https://nethesis.github.io/tancredi/problems#unsupported-media-type',
            'title' => 'Unsupported media type',
            'detail' => 'Send the body as application/json or application/x-www-form-urlencoded',
        ]));

        return $response
            ->withStatus(415)
            ->withHeader('Content-Type', 'application/problem+json')
            ->withHeader('Content-Language', 'en');
    }

    private function createForbiddenResponse($detail = 'Invalid client credentials'): ResponseInterface
    {
        $results = array(
            'type' => 'https://nethesis.github.io/tancredi/problems#forbidden',
            'title' => 'Access to resource is forbidden with current client privileges',
            'detail' => $detail
        );

        $response = new Response();
        $response->getBody()->write(json_encode($results));
        return $response
            ->withStatus(403)
            ->withHeader('Content-Type', 'application/problem+json')
            ->withHeader('Content-Language', 'en');
    }
}

