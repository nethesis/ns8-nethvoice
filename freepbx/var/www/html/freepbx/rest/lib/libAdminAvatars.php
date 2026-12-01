<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface;

const ADMIN_AVATARS_MAX_BYTES = 204800;
const ADMIN_AVATARS_MAX_SIDE = 512;
const ADMIN_AVATARS_TYPES = [IMAGETYPE_PNG => 'image/png', IMAGETYPE_JPEG => 'image/jpeg', IMAGETYPE_WEBP => 'image/webp'];
const ADMIN_AVATARS_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'image_invalid' => 'The picture must be a PNG, JPEG or WebP image',
    'image_too_large' => 'The picture is too large',
];

function adminAvatarsError(int $status, string $code, ?string $field = null): array
{
    $body = ['code' => $code, 'message' => ADMIN_AVATARS_MESSAGES[$code]];
    if ($field !== null) {
        $body['field'] = $field;
    }
    return [$status, $body, []];
}

function adminAvatarsSignature(string $data, string $mime): bool
{
    return match ($mime) {
        'image/png' => str_starts_with($data, "\x89PNG\r\n\x1a\n\0\0\0\x0DIHDR"),
        'image/jpeg' => str_starts_with($data, "\xFF\xD8\xFF"),
        'image/webp' => substr($data, 0, 4) === 'RIFF' && substr($data, 8, 4) === 'WEBP' && in_array(substr($data, 12, 4), ['VP8 ', 'VP8L', 'VP8X'], true),
        default => false,
    };
}

function adminAvatarsInspect(string $data): array
{
    $info = @getimagesizefromstring($data);
    $mime = is_array($info) ? (ADMIN_AVATARS_TYPES[$info[2]] ?? null) : null;
    if ($mime === null || !adminAvatarsSignature($data, $mime) || $info[0] < 1 || $info[1] < 1) {
        return [null, 'image_invalid'];
    }
    if ($info[0] > ADMIN_AVATARS_MAX_SIDE || $info[1] > ADMIN_AVATARS_MAX_SIDE) {
        return [null, 'image_too_large'];
    }
    return [$mime, null];
}

function adminAvatarsResponse(ResponseInterface $response, ?array $avatar): ResponseInterface
{
    if ($avatar === null) {
        return $response->withHeader('Cache-Control', 'no-store')->withStatus(204);
    }
    $response->getBody()->write($avatar['image']);
    return $response
        ->withHeader('Content-Type', $avatar['mime'])
        ->withHeader('Content-Length', (string) strlen($avatar['image']))
        ->withHeader('Content-Disposition', 'inline')
        ->withHeader('X-Content-Type-Options', 'nosniff')
        ->withHeader('Content-Security-Policy', "default-src 'none'; sandbox")
        ->withHeader('Cache-Control', 'private, no-store')
        ->withStatus(200);
}

class AdminAvatars
{
    public function __construct(private $db)
    {
    }

    public function get(string $username): ?array
    {
        if ($username === '') {
            return null;
        }
        $stmt = $this->db->prepare('SELECT mime, image FROM rest_admin_avatars WHERE username = ?');
        $stmt->execute([$username]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }
        $image = is_resource($row['image']) ? stream_get_contents($row['image']) : (string) $row['image'];
        if (!in_array($row['mime'], ADMIN_AVATARS_TYPES, true) || !adminAvatarsSignature($image, $row['mime'])) {
            return null;
        }
        return ['mime' => $row['mime'], 'image' => $image];
    }

    public function save(string $username, $body): array
    {
        if ($username === '' || !is_array($body) || count($body) !== 1 || !is_string($body['image'] ?? null)) {
            return adminAvatarsError(400, 'invalid_request');
        }
        $encoded = $body['image'];
        if (strlen($encoded) > intdiv(ADMIN_AVATARS_MAX_BYTES + 2, 3) * 4) {
            return adminAvatarsError(413, 'image_too_large', 'image');
        }
        $data = base64_decode($encoded, true);
        if ($data === false || $data === '') {
            return adminAvatarsError(400, 'image_invalid', 'image');
        }
        if (strlen($data) > ADMIN_AVATARS_MAX_BYTES) {
            return adminAvatarsError(413, 'image_too_large', 'image');
        }
        [$mime, $error] = adminAvatarsInspect($data);
        if ($mime === null) {
            return adminAvatarsError($error === 'image_too_large' ? 413 : 400, $error, 'image');
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM rest_admin_avatars WHERE username = ?')->execute([$username]);
            $insert = $this->db->prepare('INSERT INTO rest_admin_avatars (username, mime, image, updated_at) VALUES (?, ?, ?, ?)');
            $insert->bindValue(1, $username);
            $insert->bindValue(2, $mime);
            $insert->bindValue(3, $data, PDO::PARAM_LOB);
            $insert->bindValue(4, gmdate('Y-m-d H:i:s'));
            $insert->execute();
            $this->db->commit();
        } catch (Throwable $exception) {
            $this->db->rollBack();
            throw $exception;
        }
        return [204, null, []];
    }

    public function remove(string $username): array
    {
        if ($username === '') {
            return adminAvatarsError(400, 'invalid_request');
        }
        $this->db->prepare('DELETE FROM rest_admin_avatars WHERE username = ?')->execute([$username]);
        return [204, null, []];
    }
}

function adminAvatarsDefault(): AdminAvatars
{
    return new AdminAvatars(FreePBX::Database());
}
