//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as v from 'valibot'
import { apiV2 } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import {
  buildGroupFormSchema,
  createGroup,
  GroupMembersError,
  diffGroupMembers,
  filterGroups,
  getGroupNameIssue,
  getGroupUsernames,
  groupPermissionName,
  isUserDomainGroup,
  getGroups,
  parseAllGroupMembers,
  parseGroups,
  parseGroupUserIds,
  updateGroup,
  type Group,
} from './groups'
import type { User } from '@/lib/users/users'

const user = (id: number, username: string, displayName = username): User => ({
  id,
  username,
  displayName,
  mainExtension: String(300 + id),
  profileId: 1,
  email: '',
  devices: [],
})

const users = [
  user(1, 'm.rossi', 'Mario Rossi'),
  user(2, 'a.miller', 'Anna Miller'),
  user(3, 'b.lee'),
]

const sales: Group = { id: 7, name: 'Sales', userIds: [1, 2] }
const support: Group = { id: 8, name: 'Support', userIds: [] }

describe('parseGroups', () => {
  it('should accept numeric ids as numbers or strings', () => {
    expect(
      parseGroups([
        { id: 2, name: 'Sales' },
        { id: '3', name: 'IT' },
      ]),
    ).toEqual([
      { id: 2, name: 'Sales', source: 'nethvoice' },
      { id: 3, name: 'IT', source: 'nethvoice' },
    ])
  })

  it('should keep the source of the groups imported from the user domain', () => {
    const groups = parseGroups([
      { id: 2, name: 'Sales', source: 'user_domain' },
      { id: 3, name: 'IT', source: 'nethvoice' },
    ])

    expect(groups.map((group) => group.source)).toEqual(['user_domain', 'nethvoice'])
    expect(groups.map(isUserDomainGroup)).toEqual([true, false])
  })

  it('should reject an unknown source', () => {
    expect(() => parseGroups([{ id: 2, name: 'Sales', source: 'ldap' }])).toThrow()
  })

  it('should reject a group without a name', () => {
    expect(() => parseGroups([{ id: 1 }])).toThrow()
  })
})

describe('parseGroupUserIds', () => {
  it('should return the user ids of the members', () => {
    expect(parseGroupUserIds({ user_ids: [2, '5'] })).toEqual([2, 5])
  })
})

describe('groupPermissionName', () => {
  it('should strip non alphanumeric characters like the backend', () => {
    expect(groupPermissionName('Sales-1 Team')).toBe('grp_sales1team')
  })
})

describe('buildGroupFormSchema', () => {
  const validate = (name: string, others: string[] = ['Sales']) =>
    v.safeParse(buildGroupFormSchema(others), { name, userIds: [] })

  it('should trim a valid name', () => {
    const result = validate('  Support ')
    expect(result.success && result.output.name).toBe('Support')
  })

  it('should require a name', () => {
    expect(validate('   ').issues?.[0].message).toBe('groups.name_required')
  })

  it('should reject a duplicate name ignoring case', () => {
    expect(validate('sales').issues?.[0].message).toBe('groups.name_already_exists')
  })

  it('should reject a name that maps to the same permission', () => {
    expect(validate('Sa-les').issues?.[0].message).toBe('groups.name_too_similar')
  })

  it('should reject a name without letters or digits', () => {
    expect(validate('---').issues?.[0].message).toBe('groups.name_needs_letter_or_digit')
  })

  it('should reject a name longer than the column', () => {
    expect(validate('x'.repeat(66)).issues?.[0].message).toBe('groups.name_too_long')
  })

  it('should reject a comma, which separates the groups a contact is shared with', () => {
    expect(validate('North, South').issues?.[0].message).toBe('groups.name_cannot_contain_commas')
  })

  it('should accept the current name with another case when it is not among the others', () => {
    expect(validate('SALES', ['Support']).success).toBe(true)
  })
})

describe('diffGroupMembers', () => {
  it('should list added and removed users', () => {
    expect(diffGroupMembers([1, 2, 3], [2, 4])).toEqual({ added: [4], removed: [1, 3] })
  })
})

describe('getGroupUsernames', () => {
  it('should return sorted usernames of the members', () => {
    expect(getGroupUsernames(sales, users)).toEqual(['a.miller', 'm.rossi'])
  })
})

describe('filterGroups', () => {
  it('should match the group name', () => {
    expect(filterGroups([sales, support], users, 'supp')).toEqual([support])
  })

  it('should match the username or name of a member', () => {
    expect(filterGroups([sales, support], users, 'anna')).toEqual([sales])
  })

  it('should return all groups without a filter', () => {
    expect(filterGroups([sales, support], users, '')).toHaveLength(2)
  })
})

describe('getGroups', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads the members of every group in one request, alongside the list', async () => {
    const get = vi.spyOn(apiV2, 'GET').mockImplementation(((path: string) =>
      Promise.resolve({
        data:
          path === '/groups'
            ? {
                code: 200,
                message: 'groups listed',
                data: {
                  groups: [
                    { id: 2, name: 'Support' },
                    { id: 1, name: 'Sales', source: 'user_domain' },
                    { id: 3, name: 'Empty' },
                  ],
                },
              }
            : {
                code: 200,
                message: 'group members listed',
                data: {
                  members: [
                    { group_id: 1, user_ids: [4] },
                    { group_id: 2, user_ids: [2, 3] },
                  ],
                },
              },
        response: new Response(),
      })) as never)

    await expect(getGroups()).resolves.toEqual([
      { id: 3, name: 'Empty', source: 'nethvoice', userIds: [] },
      { id: 1, name: 'Sales', source: 'user_domain', userIds: [4] },
      { id: 2, name: 'Support', source: 'nethvoice', userIds: [2, 3] },
    ])
    expect(get.mock.calls.map((call: unknown[]) => call[0])).toEqual(['/groups', '/groups/members'])
  })

  it('rejects members that are not numeric ids', () => {
    expect(() => parseAllGroupMembers([{ group_id: 1, user_ids: ['x'] }])).toThrow()
    expect(parseAllGroupMembers([{ group_id: '4', user_ids: ['5'] }])).toEqual(new Map([[4, [5]]]))
  })
})

describe('createGroup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('tells which group was created when its users cannot be added', async () => {
    const failure = new ApiError({
      status: 500,
      method: 'POST',
      url: '/v2/groups/9/members',
      body: null,
    })
    const post = vi.spyOn(apiV2, 'POST').mockResolvedValueOnce({
      data: { code: 201, message: 'group created', data: { id: 9 } },
      response: new Response(),
    } as never)
    const put = vi.spyOn(apiV2, 'PUT').mockRejectedValueOnce(failure)

    const error = await createGroup({ name: 'Marketing', userIds: [2] }).catch((caught) => caught)

    expect(error).toBeInstanceOf(GroupMembersError)
    expect(error).toMatchObject({ groupId: 9, cause: failure })
    expect(post).toHaveBeenCalledWith('/groups', { body: { name: 'Marketing' } })
    expect(put).toHaveBeenCalledWith('/groups/{id}/members', {
      params: { path: { id: 9 } },
      body: { user_ids: [2] },
    })
  })

  it('does not wrap the failure of the group creation', async () => {
    const failure = new ApiError({ status: 409, method: 'POST', url: '/v2/groups', body: null })
    vi.spyOn(apiV2, 'POST').mockRejectedValueOnce(failure)

    await expect(createGroup({ name: 'Marketing', userIds: [2] })).rejects.toBe(failure)
  })
})

describe('updateGroup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renames the group before saving its users', async () => {
    const put = vi
      .spyOn(apiV2, 'PUT')
      .mockResolvedValue({ data: undefined, response: new Response() } as never)

    await updateGroup(sales, { name: 'Sales Team', userIds: [1, 2, 3] })

    expect(put).toHaveBeenNthCalledWith(1, '/groups/{id}', {
      params: { path: { id: 7 } },
      body: { name: 'Sales Team' },
    })
    expect(put).toHaveBeenNthCalledWith(2, '/groups/{id}/members', {
      params: { path: { id: 7 } },
      body: { user_ids: [1, 2, 3] },
    })
  })

  it('does not save the users when they did not change', async () => {
    const put = vi.spyOn(apiV2, 'PUT')

    await updateGroup(sales, { name: 'Sales', userIds: [2, 1] })

    expect(put).not.toHaveBeenCalled()
  })

  it('does not rename a group whose name did not change', async () => {
    const put = vi
      .spyOn(apiV2, 'PUT')
      .mockResolvedValue({ data: undefined, response: new Response() } as never)

    await updateGroup(sales, { name: 'Sales', userIds: [1, 2, 3] })

    expect(put).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledWith('/groups/{id}/members', expect.anything())
  })

  it('does not save the users when the rename is refused', async () => {
    const failure = new ApiError({ status: 409, method: 'PUT', url: '/v2/groups/7', body: null })
    const put = vi.spyOn(apiV2, 'PUT').mockRejectedValueOnce(failure)

    await expect(updateGroup(sales, { name: 'Sales Team', userIds: [1] })).rejects.toBe(failure)
    expect(put).toHaveBeenCalledTimes(1)
  })
})

describe('getGroupNameIssue', () => {
  const failure = (status: number, body: unknown) =>
    new ApiError({ status, method: 'PUT', url: '/cti/groups/7', body })

  it('tells that the new name makes the phonebook sharing too long', () => {
    expect(
      getGroupNameIssue(
        failure(409, {
          message: 'The group cannot be renamed: ...',
          errors: [
            'The sharing of 2 phonebook contacts would be longer than 255 characters',
            'The sharing of the phonebook source custom_3 would be longer than 255 characters',
          ],
        }),
      ),
    ).toBe('groups.name_makes_sharing_too_long')
  })

  it('keeps the other refusals of a rename as they are', () => {
    expect(
      getGroupNameIssue(
        failure(409, {
          message: 'The group cannot be renamed: ...',
          errors: [
            'The sharing of 2 phonebook contacts would be longer than 255 characters',
            'The phonebook source custom_3 cannot be written',
          ],
        }),
      ),
    ).toBeNull()
    expect(getGroupNameIssue(failure(500, null))).toBeNull()
    expect(getGroupNameIssue(new Error('boom'))).toBeNull()
  })

  it('maps the name checks of the server to the messages of the form', () => {
    expect(
      getGroupNameIssue(failure(409, { message: 'A group with a similar name already exists' })),
    ).toBe('groups.name_too_similar')
    expect(
      getGroupNameIssue(failure(400, { message: 'The group name cannot contain commas' })),
    ).toBe('groups.name_cannot_contain_commas')
    expect(
      getGroupNameIssue(failure(400, { message: 'The group name must be at most 65 characters' })),
    ).toBe('groups.name_too_long')
  })

  it('reads the name checks of the envelope of the REST API v2', () => {
    expect(
      getGroupNameIssue(
        failure(409, {
          code: 409,
          message: 'a group with this name already exists',
          data: { type: 'conflict' },
        }),
      ),
    ).toBe('groups.name_already_exists')
    expect(
      getGroupNameIssue(
        failure(400, {
          code: 400,
          message: 'validation failed',
          data: { type: 'validation_error', errors: [{ key: 'name', message: 'required' }] },
        }),
      ),
    ).toBe('groups.name_required')
    expect(
      getGroupNameIssue(
        failure(400, {
          code: 400,
          message: 'validation failed',
          data: {
            type: 'validation_error',
            errors: [{ key: 'name', message: 'needs_letter_or_digit' }],
            details: { message: 'The group name must contain a letter or a digit' },
          },
        }),
      ),
    ).toBe('groups.name_needs_letter_or_digit')
    expect(
      getGroupNameIssue(
        failure(409, {
          code: 409,
          message: 'the group cannot be renamed',
          data: {
            type: 'conflict',
            details: ['The sharing of 2 phonebook contacts would be longer than 255 characters'],
          },
        }),
      ),
    ).toBe('groups.name_makes_sharing_too_long')
  })
})
