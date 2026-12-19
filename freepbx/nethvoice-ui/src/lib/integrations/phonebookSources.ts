//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { isApiError } from '@/lib/api/errors'
import type { components } from '@/lib/api/schema-v2'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural, foldText } from '@/lib/common'
import { isLocalHost } from './dbConnections'
import { getServerErrorField } from './errors'
import { type FieldIssues, isValidPort, requiredText, validateForm } from './validation'

export const PHONEBOOK_SOURCES_KEY = 'phonebookSources'
export const PHONEBOOK_FIELDS_KEY = 'phonebookFields'
export const PHONEBOOK_STATUS_KEY = 'phonebookStatus'

export const PHONEBOOK_STATUS_POLL_INTERVAL = 5000

export const PHONEBOOK_STATUS_REFRESH_INTERVAL = 60_000

export const PHONEBOOK_SOURCE_KINDS = ['mysql', 'mssql', 'csv', 'infinity'] as const

export type PhonebookSourceKind = (typeof PHONEBOOK_SOURCE_KINDS)[number]

export const DEFAULT_SYNC_INTERVAL = 1440

export const DEFAULT_SOURCE_QUERY = 'SELECT * FROM [table]'

export const NOT_IMPORTED = '-'

export const PREVIEW_ROWS = 3

export const CSV_MAX_SIZE = 8 * 1024 * 1024

export const PHONEBOOK_TEXT_MAX_LENGTH = 255

const CSV_EXTENSIONS = ['.csv', '.txt']

export const UPLOADED_CSV_PREFIX = 'file:///var/lib/nethvoice/phonebook/uploads/'

export const INFINITY_FIELD_MAPPING = [
  { source: 'name', field: 'name' },
  { source: 'company', field: 'company' },
  { source: 'mobile_phone', field: 'cellphone' },
  { source: 'work_phone', field: 'workphone' },
  { source: 'home_phone', field: 'homephone' },
  { source: 'fax', field: 'fax' },
  { source: 'work_email', field: 'workemail' },
  { source: 'home_email', field: 'homeemail' },
  { source: 'address', field: 'workstreet' },
  { source: 'office', field: 'title' },
  { source: 'office_status_id', field: 'notes' },
]

export const PHONEBOOK_FIELD_ORDER = [
  'name',
  'firstname',
  'lastname',
  'company',
  'title',
  'job',
  'workphone',
  'workphone2',
  'cellphone',
  'cellphone2',
  'homephone',
  'otherphone',
  'fax',
  'workemail',
  'homeemail',
  'otheremail',
  'workstreet',
  'workpob',
  'workcity',
  'workprovince',
  'workpostalcode',
  'workcountry',
  'homestreet',
  'homepob',
  'homecity',
  'homeprovince',
  'homepostalcode',
  'homecountry',
  'url',
  'notes',
  'facebook',
  'instagram',
  'linkedin',
  'owner_id',
]

const COLUMN_SYNONYMS: Record<string, string[]> = {
  name: ['contact_name', 'referente', 'nome'],
  company: ['company_name', 'ragionesociale', 'azienda'],
  workphone: ['phone', 'telefono'],
  cellphone: ['mobile', 'cellulare'],
  workemail: ['email'],
  workcity: ['city', 'citta'],
}

export const NAME_FIELDS = ['name', 'firstname', 'lastname']

const DEFAULT_PORTS: Record<PhonebookSourceKind, string> = {
  mysql: '3306',
  mssql: '1433',
  csv: '',
  infinity: '',
}

const HIDDEN_SOURCE_COLUMNS = ['type']

const OWNER_FIELD = 'owner_id'

type PhonebookSourceInput = components['schemas']['V2IntegrationsPhonebookSourceInput']

type PhonebookTestInput = components['schemas']['V2IntegrationsPhonebookTestInput']

const TextSchema = v.pipe(
  v.nullish(v.union([v.string(), v.number()]), ''),
  v.transform((value) => String(value)),
)

const RawSourceSchema = v.object({
  db_type: v.string(),
  host: TextSchema,
  port: TextSchema,
  password: TextSchema,
  has_password: v.optional(v.boolean()),
  db_name: TextSchema,
  query: TextSchema,
  url: TextSchema,
  username: TextSchema,
  mapping: v.nullish(v.union([v.record(v.string(), v.string()), v.array(v.unknown())]), {}),
  interval: v.nullish(v.union([v.number(), v.string()]), DEFAULT_SYNC_INTERVAL),
  name: TextSchema,
  access: TextSchema,
  enabled: v.nullish(v.union([v.boolean(), v.string(), v.number()]), false),
})

const SourcesResponseSchema = v.union([v.record(v.string(), RawSourceSchema), v.array(v.unknown())])

const FieldsResponseSchema = v.array(v.string())

const RowsSchema = v.array(v.record(v.string(), v.unknown()))

const TestResponseSchema = v.union([
  RowsSchema,
  v.object({
    rows: RowsSchema,
    total: v.pipe(v.number(), v.integer(), v.minValue(0)),
    columns: v.optional(v.array(v.string())),
  }),
])

const READ_ERROR_KINDS = [
  'connection',
  'auth',
  'query',
  'file',
  'http',
  'format',
  'unknown',
] as const

export type PhonebookReadErrorKind = (typeof READ_ERROR_KINDS)[number]

const TestFailureSchema = v.object({
  status: v.literal(false),
  error: v.optional(
    v.object({
      kind: v.fallback(v.picklist(READ_ERROR_KINDS), 'unknown'),
      details: v.fallback(v.string(), ''),
    }),
  ),
})

const UploadResponseSchema = v.object({
  uri: v.pipe(v.string(), v.startsWith('file:///')),
})

const SourceIdResponseSchema = v.object({ id: v.string() })

const SourceListSchema = v.array(v.looseObject({ id: v.string() }))

const V2TestResponseSchema = v.object({
  success: v.boolean(),
  rows: RowsSchema,
  total: v.nullable(v.number()),
  columns: v.array(v.string()),
  error: v.nullable(v.object({ kind: v.string(), details: v.string() })),
})

const SyncStatusResponseSchema = v.array(
  v.object({
    id: v.string(),
    status: v.picklist(['running', 'ok', 'partial', 'failed']),
    started_at: v.string(),
    finished_at: v.nullish(v.string(), null),
    imported: v.nullish(v.number(), null),
    message: v.nullish(v.string(), null),
  }),
)

export type PhonebookSource = {
  id: string
  name: string
  kind: PhonebookSourceKind | 'unknown'
  host: string
  port: string
  user: string
  hasPassword: boolean
  database: string
  query: string
  url: string
  username: string
  mapping: Record<string, string>
  interval: number
  groups: string[]
  sharedWithNoGroup?: boolean
  enabled: boolean
}

export type CsvFrom = 'url' | 'upload'

export type PhonebookSourceForm = {
  kind: PhonebookSourceKind
  name: string
  host: string
  port: string
  user: string
  password: string
  database: string
  query: string
  csvFrom: CsvFrom
  url: string
  uploadedUrl: string
  username: string
  mapping: Record<string, string>
  interval?: number
  sharing: 'public' | 'groups'
  groups: string[]
  enabled: boolean
}

export type PhonebookPreview = {
  rows: Record<string, string>[]
  columns: string[]
  total?: number
}

export type PhonebookTestResult =
  ({ ok: true } & PhonebookPreview) | { ok: false; kind: PhonebookReadErrorKind; details: string }

export type PhonebookSyncState = 'running' | 'ok' | 'partial' | 'failed'

export type PhonebookSyncStatus = {
  id: string
  status: PhonebookSyncState
  startedAt: Date
  finishedAt: Date | null
  imported: number | null
  message: string | null
}

export type LastSyncDisplay =
  | { state: 'syncing' }
  | { state: 'never' }
  | { state: 'ok' | 'partial' | 'failed'; day: 'today' | 'yesterday' | 'date'; at: Date }

export type FieldOption = { id: string; label: string; description?: string }

export type SourceFieldsContext = {
  existing?: PhonebookSource
  sameQuery?: boolean
  otherNames?: string[]
  hasFile?: boolean
}

export const isPhonebookSourceKind = (kind: string): kind is PhonebookSourceKind =>
  PHONEBOOK_SOURCE_KINDS.some((item) => item === kind)

export const isDatabaseKind = (kind: string): kind is 'mysql' | 'mssql' =>
  kind === 'mysql' || kind === 'mssql'

export const isPbxDatabaseSource = (source: Pick<PhonebookSource, 'kind' | 'host'>): boolean =>
  isDatabaseKind(source.kind) && isLocalHost(source.host)

export const isUploadedCsv = (url: string) => url.startsWith(UPLOADED_CSV_PREFIX)

export const getUploadedCsvName = (url: string): string | undefined => {
  const name = isUploadedCsv(url) ? url.slice(UPLOADED_CSV_PREFIX.length) : ''
  return /^[\w-]+\.csv$/.test(name) ? name : undefined
}

export const validateCsvFile = (file: Pick<File, 'name' | 'size'>): string => {
  const name = file.name.toLowerCase()

  if (!CSV_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return 'integrations.phonebook.csv_file_invalid'
  }

  if (file.size === 0) {
    return 'integrations.phonebook.csv_file_empty'
  }

  if (file.size > CSV_MAX_SIZE) {
    return 'integrations.phonebook.csv_file_too_large'
  }
  return ''
}

export const isCsvUploadRejected = (error: unknown): boolean =>
  isApiError(error) && error.status === 400

export const getDefaultPort = (kind: PhonebookSourceKind) => DEFAULT_PORTS[kind]

export const parseSharingGroups = (access: string): string[] =>
  access.startsWith('group:')
    ? access
        .slice('group:'.length)
        .split(',')
        .map((group) => group.trim())
        .filter((group) => group !== '')
    : []

export const isSharedWithNoGroup = (access: string): boolean =>
  access.startsWith('group:') && parseSharingGroups(access).length === 0

export const buildAccess = (groups: string[]): string =>
  groups.length > 0 ? `group:${groups.join(',')}` : 'public'

const cleanMapping = (mapping: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(mapping).filter(([, field]) => field !== '' && field !== NOT_IMPORTED),
  )

export const parsePhonebookSources = (raw: unknown): PhonebookSource[] => {
  const response = v.parse(SourcesResponseSchema, raw)

  if (Array.isArray(response)) {
    return []
  }

  return Object.entries(response)
    .map(([id, source]): PhonebookSource => {
      const interval = Number(source.interval)
      const database = isDatabaseKind(source.db_type)

      return {
        id,
        name: source.name || source.db_name || id,
        kind: isPhonebookSourceKind(source.db_type) ? source.db_type : 'unknown',
        host: source.host,
        port: source.port,
        user: database ? source.username : '',
        hasPassword: source.has_password ?? source.password !== '',
        database: source.db_name,
        query: source.query,
        url: source.url,
        username: database ? '' : source.username,
        mapping: Array.isArray(source.mapping) ? {} : cleanMapping(source.mapping),
        interval: Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_SYNC_INTERVAL,
        groups: parseSharingGroups(source.access),
        sharedWithNoGroup: isSharedWithNoGroup(source.access),
        enabled: [true, 'true', '1', 1].includes(source.enabled),
      }
    })
    .sort((a, b) => compareNatural(a.name, b.name))
}

const toText = (value: unknown): string => (value == null ? '' : String(value))

export const parsePhonebookTestResult = (raw: unknown): PhonebookTestResult => {
  const failure = v.safeParse(TestFailureSchema, raw)

  if (failure.success) {
    return {
      ok: false,
      kind: failure.output.error?.kind ?? 'unknown',
      details: failure.output.error?.details.trim() ?? '',
    }
  }
  const result = v.safeParse(TestResponseSchema, raw)

  if (!result.success) {
    return { ok: false, kind: 'unknown', details: '' }
  }
  const [rawRows, total, header] = Array.isArray(result.output)
    ? [result.output, undefined, undefined]
    : [result.output.rows, result.output.total, result.output.columns]
  const rows = rawRows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([column, value]) => [column, toText(value)])),
  )

  return {
    ok: true,
    columns: [...new Set([...(header ?? []), ...rows.flatMap((row) => Object.keys(row))])],
    rows: total === 0 ? [] : rows.slice(0, PREVIEW_ROWS),
    ...(total === undefined ? {} : { total }),
  }
}

export type PhonebookText = { key: string; params?: Record<string, string | number> }

const SERVER_MESSAGES: [RegExp, (match: RegExpMatchArray) => PhonebookText][] = [
  [
    /^none of the selected sharing groups exist$/i,
    () => ({ key: 'integrations.phonebook.server_groups_missing' }),
  ],
  [/^invalid source url$/i, () => ({ key: 'integrations.phonebook.server_url_not_allowed' })],
  [
    /^enter the password to connect to a different server$/i,
    () => ({ key: 'integrations.password_server_changed_helper' }),
  ],
  [/^missing value: /i, () => ({ key: 'integrations.phonebook.server_missing_value' })],
  [/^csv separator must be a comma$/i, () => ({ key: 'integrations.phonebook.server_csv_comma' })],
  [
    /^phonebook source not found$/i,
    () => ({ key: 'integrations.phonebook.server_source_not_found' }),
  ],
  [
    /^source name too long$/i,
    () => ({
      key: 'integrations.phonebook.name_too_long',
      params: { max: PHONEBOOK_TEXT_MAX_LENGTH },
    }),
  ],
  [
    /^sharing groups too long$/i,
    () => ({
      key: 'integrations.phonebook.groups_too_long',
      params: { max: PHONEBOOK_TEXT_MAX_LENGTH },
    }),
  ],
  [/^invalid or missing owner$/i, () => ({ key: 'integrations.phonebook.server_owner_invalid' })],
  [/^mapping must include /i, () => ({ key: 'integrations.phonebook.no_name_column_import' })],
  [/^csv file not found$/i, () => ({ key: 'integrations.phonebook.server_file_missing' })],
  [/^empty csv file$/i, () => ({ key: 'integrations.phonebook.csv_file_empty' })],
  [
    /^no mapped columns found in csv$/i,
    () => ({ key: 'integrations.phonebook.server_no_mapped_columns' }),
  ],
  [
    /^file upload (is required|error)$/i,
    () => ({ key: 'integrations.phonebook.server_upload_failed' }),
  ],
  [
    /^(the sync was interrupted|interrupted by sig\w+)$/i,
    () => ({ key: 'integrations.phonebook.server_sync_interrupted' }),
  ],
  [
    /^the source did not answer within (the time limit|\d+ seconds)$/i,
    () => ({ key: 'integrations.phonebook.server_time_limit' }),
  ],
  [
    /^(\d+) contacts? could not be imported$/i,
    (match) => ({
      key: 'integrations.phonebook.server_contacts_rejected',
      params: { count: Number(match[1]) },
    }),
  ],
  [
    /^the file exceeds the maximum size of (\d+) mb$/i,
    (match) => ({ key: 'integrations.phonebook.csv_file_too_large', params: { size: match[1] } }),
  ],
]

export const getPhonebookServerText = (message: string): PhonebookText | undefined => {
  const text = message.trim()

  for (const [pattern, toText] of SERVER_MESSAGES) {
    const match = text.match(pattern)

    if (match) {
      return toText(match)
    }
  }
  return undefined
}

export const getReadErrorTexts = (
  kind: PhonebookReadErrorKind,
  sourceKind: PhonebookSourceKind,
): { title: string; description: string } => {
  const database = isDatabaseKind(sourceKind)

  switch (kind) {
    case 'connection':
    case 'auth':
      if (sourceKind === 'csv') {
        return {
          title: 'integrations.phonebook.cannot_download_file',
          description: 'integrations.phonebook.read_error_csv_connection',
        }
      }
      return {
        title: database
          ? 'integrations.phonebook.cannot_connect_database'
          : 'integrations.phonebook.cannot_connect_infinity',
        description:
          kind === 'auth'
            ? 'integrations.phonebook.read_error_auth'
            : database
              ? 'integrations.phonebook.read_error_connection_database'
              : 'integrations.phonebook.read_error_connection_infinity',
      }
    case 'query':
      return {
        title: 'integrations.phonebook.cannot_run_query',
        description: 'integrations.phonebook.read_error_query',
      }
    case 'http':
      return {
        title:
          sourceKind === 'infinity'
            ? 'integrations.phonebook.cannot_connect_infinity'
            : 'integrations.phonebook.cannot_download_file',
        description: 'integrations.phonebook.read_error_http',
      }
    case 'file':
    case 'format':
      if (kind === 'file' || sourceKind === 'csv') {
        return {
          title: 'integrations.phonebook.cannot_read_file',
          description: 'integrations.phonebook.read_error_file',
        }
      }
      return {
        title: 'integrations.phonebook.cannot_read_source',
        description: 'integrations.phonebook.read_error_format',
      }
    default:
      return {
        title: 'integrations.phonebook.cannot_read_source',
        description: 'integrations.phonebook.read_error_unknown',
      }
  }
}

export const emptyPhonebookSourceForm = (): PhonebookSourceForm => ({
  kind: 'mysql',
  name: '',
  host: '',
  port: '',
  user: '',
  password: '',
  database: '',
  query: DEFAULT_SOURCE_QUERY,
  csvFrom: 'url',
  url: '',
  uploadedUrl: '',
  username: '',
  mapping: {},
  sharing: 'public',
  groups: [],
  enabled: true,
})

export const toPhonebookSourceForm = (source: PhonebookSource): PhonebookSourceForm => {
  const uploaded = source.kind === 'csv' && isUploadedCsv(source.url)

  return {
    kind: source.kind === 'unknown' ? 'mysql' : source.kind,
    name: source.name,
    host: source.host,
    port: source.port,
    user: source.user,
    password: '',
    database: source.database,
    query: source.query,
    csvFrom: uploaded ? 'upload' : 'url',
    url: uploaded ? '' : source.url,
    uploadedUrl: uploaded ? source.url : '',
    username: source.username,
    mapping: { ...source.mapping },
    interval: source.interval,
    sharing: source.groups.length > 0 || source.sharedWithNoGroup ? 'groups' : 'public',
    groups: [...source.groups],
    enabled: source.enabled,
  }
}

export const getConnectionSignature = (form: PhonebookSourceForm, fileKey = ''): string =>
  JSON.stringify(
    isDatabaseKind(form.kind)
      ? [form.kind, form.database, form.host, form.port, form.user, form.password, form.query]
      : form.kind === 'csv'
        ? [form.kind, form.csvFrom, form.csvFrom === 'url' ? form.url : fileKey]
        : [form.kind, form.url, form.username, form.password],
  )

export const getFormSnapshot = (form: PhonebookSourceForm, fileKey: string): string =>
  JSON.stringify([{ ...form, mapping: cleanMapping(form.mapping) }, fileKey])

export const getFileKey = (file: Pick<File, 'name' | 'size' | 'lastModified'> | null): string =>
  file ? `${file.name}|${file.size}|${file.lastModified}` : ''

export const getMappingColumns = (columns: string[]): string[] =>
  columns.filter((column) => !HIDDEN_SOURCE_COLUMNS.includes(column))

export const getInfinityPreviewColumns = (rows: Record<string, string>[]): string[] =>
  INFINITY_FIELD_MAPPING.map(({ field }) => field).filter((field) =>
    rows.some((row) => field in row),
  )

export const orderPhonebookFields = (fields: string[]): string[] => [
  ...PHONEBOOK_FIELD_ORDER.filter((field) => fields.includes(field)),
  ...fields.filter((field) => !PHONEBOOK_FIELD_ORDER.includes(field)),
]

export const getAvailableFields = (
  fields: string[],
  mapping: Record<string, string>,
  column: string,
  withOwner: boolean,
): string[] => {
  const usedByOthers = Object.entries(mapping)
    .filter(([source]) => source !== column)
    .map(([, field]) => field)

  return orderPhonebookFields(fields).filter(
    (field) => !usedByOthers.includes(field) && (withOwner || field !== OWNER_FIELD),
  )
}

const matchesField = (column: string, field: string): boolean => {
  const name = foldText(column)
  return name === field || (COLUMN_SYNONYMS[field] ?? []).includes(name)
}

export const suggestMapping = (
  columns: string[],
  fields: string[],
  mapping: Record<string, string>,
  withOwner: boolean,
): Record<string, string> => {
  const suggested: Record<string, string> = {}

  for (const column of getMappingColumns(columns)) {
    if (mapping[column]) {
      suggested[column] = mapping[column]
    }
  }

  for (const column of getMappingColumns(columns)) {
    if (column in suggested) {
      continue
    }
    const field = getAvailableFields(fields, suggested, column, withOwner).find((candidate) =>
      matchesField(column, candidate),
    )

    if (field) {
      suggested[column] = field
    }
  }
  return suggested
}

export const completeMapping = (
  columns: string[],
  mapping: Record<string, string>,
): Record<string, string> =>
  Object.fromEntries(
    getMappingColumns(columns).map((column) => [column, mapping[column] || NOT_IMPORTED]),
  )

export const validatePhonebookMapping = (
  columns: string[],
  mapping: Record<string, string>,
): FieldIssues =>
  Object.fromEntries(
    getMappingColumns(columns)
      .filter((column) => !mapping[column])
      .map((column) => [column, 'integrations.phonebook.field_required']),
  )

export const hasNameColumn = (mapping: Record<string, string>): boolean =>
  Object.values(mapping).includes('name')

export const hasAnyNameColumn = (mapping: Record<string, string>): boolean =>
  Object.values(mapping).some((field) => NAME_FIELDS.includes(field))

const isTooLong = (text: string): boolean => [...text].length > PHONEBOOK_TEXT_MAX_LENGTH

export const isNameTaken = (name: string, otherNames: string[]): boolean => {
  const wanted = name.trim().toLowerCase()
  return wanted !== '' && otherNames.some((other) => other.trim().toLowerCase() === wanted)
}

const OptionalPortSchema = v.pipe(
  v.string(),
  v.trim(),
  v.check((port) => port === '' || isValidPort(port), 'integrations.port_invalid'),
)

const HTTP_URL = /^https?:\/\/\S+$/i

const isInfinityUrl = (url: string): boolean =>
  url.includes('://') ? HTTP_URL.test(url) : /^[^\s/]\S*$/.test(url)

const buildSourceSchema = (passwordRequired: boolean) => {
  const name = requiredText('integrations.phonebook.name_required')
  const password = passwordRequired ? requiredText('integrations.password_required') : v.string()

  return v.variant('kind', [
    v.object({
      kind: v.literal('mysql'),
      name,
      database: requiredText('integrations.cards.database_name_required'),
      host: requiredText('integrations.cards.database_address_required'),
      port: OptionalPortSchema,
      user: requiredText('integrations.cards.database_username_required'),
      password,
      query: v.pipe(
        requiredText('integrations.query_required'),
        v.check((query) => !query.includes('[table]'), 'integrations.phonebook.query_table'),
      ),
    }),
    v.object({
      kind: v.literal('mssql'),
      name,
      database: requiredText('integrations.cards.database_name_required'),
      host: v.pipe(
        requiredText('integrations.cards.database_address_required'),
        v.check((host) => !host.includes('\\'), 'integrations.phonebook.mssql_instance'),
      ),
      port: OptionalPortSchema,
      user: requiredText('integrations.cards.database_username_required'),
      password,
      query: v.pipe(
        requiredText('integrations.query_required'),
        v.check((query) => !query.includes('[table]'), 'integrations.phonebook.query_table'),
      ),
    }),
    v.object({
      kind: v.literal('csv'),
      name,
      csvFrom: v.picklist(['url', 'upload']),
      url: v.string(),
    }),
    v.object({
      kind: v.literal('infinity'),
      name,
      url: v.pipe(
        requiredText('integrations.url_required'),
        v.check(isInfinityUrl, 'integrations.url_invalid'),
      ),
      username: requiredText('integrations.phonebook.username_required'),
      password,
    }),
  ])
}

const getPort = (form: PhonebookSourceForm) => form.port.trim() || getDefaultPort(form.kind)

export const isPhonebookPasswordKept = (
  form: PhonebookSourceForm,
  existing?: PhonebookSource,
  sameQuery = false,
): boolean => {
  if (!existing?.hasPassword || form.kind !== existing.kind) {
    return false
  }

  if (form.kind === 'infinity') {
    return form.url.trim() === existing.url.trim()
  }
  return (
    form.host.trim() === existing.host.trim() &&
    getPort(form) === (existing.port.trim() || getDefaultPort(form.kind)) &&
    (!sameQuery ||
      (form.database.trim() === existing.database.trim() &&
        form.user.trim() === existing.user.trim() &&
        form.query.trim() === existing.query.trim()))
  )
}

const validateCsvLocation = (
  form: PhonebookSourceForm,
  existing: PhonebookSource | undefined,
  hasFile: boolean,
): FieldIssues => {
  if (form.csvFrom === 'upload') {
    return hasFile || form.uploadedUrl ? {} : { file: 'integrations.phonebook.file_required' }
  }
  const url = form.url.trim()

  if (url === '') {
    return { url: 'integrations.url_required' }
  }

  if (!HTTP_URL.test(url) && !(existing && url === existing.url.trim())) {
    return { url: 'integrations.url_invalid' }
  }
  return {}
}

export const validatePhonebookSourceFields = (
  form: PhonebookSourceForm,
  { existing, sameQuery = false, otherNames = [], hasFile = false }: SourceFieldsContext = {},
): FieldIssues => {
  const issues = validateForm(
    buildSourceSchema(!isPhonebookPasswordKept(form, existing, sameQuery)),
    form,
  )

  if (!issues.name && isTooLong(form.name.trim())) {
    issues.name = 'integrations.phonebook.name_too_long'
  }

  if (!issues.name && isNameTaken(form.name, otherNames)) {
    issues.name = 'integrations.phonebook.name_taken'
  }

  const ordered: FieldIssues = { ...(issues.name ? { name: issues.name } : {}) }

  if (form.kind === 'csv') {
    Object.assign(ordered, validateCsvLocation(form, existing, hasFile))
  }

  for (const field of [
    'database',
    'host',
    'port',
    'url',
    'user',
    'username',
    'password',
    'query',
  ]) {
    if (issues[field]) {
      ordered[field] = issues[field]
    }
  }
  return ordered
}

export const validatePhonebookVisibility = (form: {
  sharing: 'public' | 'groups'
  groups: string[]
}): FieldIssues => {
  if (form.sharing !== 'groups') {
    return {}
  }

  if (form.groups.length === 0) {
    return { groups: 'integrations.phonebook.groups_required' }
  }
  return isTooLong(buildAccess(form.groups))
    ? { groups: 'integrations.phonebook.groups_too_long' }
    : {}
}

const buildConnection = (form: PhonebookSourceForm) => {
  const password = form.password ? { password: form.password } : {}

  if (isDatabaseKind(form.kind)) {
    return {
      db_type: form.kind,
      host: form.host.trim(),
      port: getPort(form),
      username: form.user.trim(),
      ...password,
      db_name: form.database.trim(),
      query: form.query.trim(),
    }
  }

  if (form.kind === 'csv') {
    return {
      db_type: form.kind,
      url: form.csvFrom === 'upload' ? form.uploadedUrl : form.url.trim(),
    }
  }
  return { db_type: form.kind, url: form.url.trim(), username: form.username.trim(), ...password }
}

export const isLocalHostRefusal = (error: unknown, form: PhonebookSourceForm): boolean =>
  isDatabaseKind(form.kind) && isApiError(error) && error.status === 403

export const isUrlRefusal = (error: unknown, form: PhonebookSourceForm): boolean =>
  (form.kind === 'infinity' || (form.kind === 'csv' && form.csvFrom === 'url')) &&
  isApiError(error) &&
  error.status === 400 &&
  getServerErrorField(error) === 'url'

export const getFieldRefusal = (
  error: unknown,
  form: PhonebookSourceForm,
): { field: string; issue: string } | undefined => {
  if (isLocalHostRefusal(error, form)) {
    return { field: 'host', issue: 'integrations.phonebook.host_local' }
  }
  return isUrlRefusal(error, form)
    ? { field: 'url', issue: 'integrations.phonebook.server_url_not_allowed' }
    : undefined
}

export const buildPhonebookTestPayload = (
  form: PhonebookSourceForm,
  existing?: PhonebookSource,
): PhonebookTestInput => ({
  ...buildConnection(form),
  ...(existing && !form.password && form.kind !== 'csv' ? { id: existing.id } : {}),
  with_total: true,
})

export const buildPhonebookSourcePayload = (form: PhonebookSourceForm): PhonebookSourceInput => ({
  ...buildConnection(form),
  ...(form.kind === 'infinity' ? {} : { mapping: cleanMapping(form.mapping) }),
  name: form.name.trim(),
  access: buildAccess(form.sharing === 'groups' ? form.groups : []),
  ...(form.interval === undefined ? {} : { interval: form.interval }),
  enabled: form.enabled,
})

export const parsePhonebookSyncStatuses = (raw: unknown): PhonebookSyncStatus[] =>
  v.parse(SyncStatusResponseSchema, raw).map((item) => ({
    id: item.id,
    status: item.status,
    startedAt: new Date(item.started_at),
    finishedAt: item.finished_at ? new Date(item.finished_at) : null,
    imported: item.imported,
    message: item.message,
  }))

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())

export const getLastSyncDisplay = (
  status: PhonebookSyncStatus | undefined,
  syncing: boolean,
  now: Date,
): LastSyncDisplay => {
  if (syncing || status?.status === 'running') {
    return { state: 'syncing' }
  }

  if (!status) {
    return { state: 'never' }
  }
  const at = status.finishedAt ?? status.startedAt
  const days = Math.round((startOfDay(now).getTime() - startOfDay(at).getTime()) / 86_400_000)

  return {
    state: status.status,
    day: days === 0 ? 'today' : days === 1 ? 'yesterday' : 'date',
    at,
  }
}

export const parsePhonebookSourceList = (raw: unknown): PhonebookSource[] =>
  parsePhonebookSources(
    Object.fromEntries(v.parse(SourceListSchema, raw).map((source) => [source.id, source])),
  )

export const parseV2PhonebookTestResult = (raw: unknown): PhonebookTestResult => {
  const result = v.parse(V2TestResponseSchema, raw)

  return parsePhonebookTestResult(
    result.success
      ? { rows: result.rows, total: result.total ?? result.rows.length, columns: result.columns }
      : { status: false, ...(result.error ? { error: result.error } : {}) },
  )
}

export const getPhonebookSources = async (): Promise<PhonebookSource[]> =>
  parsePhonebookSourceList(unwrap(await apiV2.GET('/phonebook-sources')).phonebook_sources)

export const getPhonebookFields = async (): Promise<string[]> =>
  v.parse(FieldsResponseSchema, unwrap(await apiV2.GET('/phonebook-fields')).fields)

export const getPhonebookSyncStatuses = async (): Promise<PhonebookSyncStatus[]> =>
  parsePhonebookSyncStatuses(unwrap(await apiV2.GET('/phonebook-sources/sync/status')).statuses)

export const savePhonebookSource = async (
  payload: PhonebookSourceInput,
  id?: string,
): Promise<string | undefined> => {
  const result = id
    ? await apiV2.PUT('/phonebook-sources/{id}', { params: { path: { id } }, body: payload })
    : await apiV2.POST('/phonebook-sources', { body: payload })

  return v.parse(SourceIdResponseSchema, unwrap(result)).id
}

export const deletePhonebookSource = async (id: string): Promise<void> => {
  await apiV2.DELETE('/phonebook-sources/{id}', { params: { path: { id } } })
}

export const testPhonebookSource = async (
  payload: PhonebookTestInput,
): Promise<PhonebookTestResult> =>
  parseV2PhonebookTestResult(
    unwrap(await apiV2.POST('/phonebook-sources/test', { body: payload })).result,
  )

export const syncPhonebookSource = async (id: string): Promise<void> => {
  await apiV2.POST('/phonebook-sources/{id}/sync', { params: { path: { id } } })
}

export const deletePhonebookUploads = async (urls: string[]): Promise<void> => {
  const names = urls.flatMap((url) => getUploadedCsvName(url) ?? [])

  await Promise.allSettled(
    names.map((name) => apiV2.DELETE('/phonebook-uploads/{name}', { params: { path: { name } } })),
  )
}

export const uploadPhonebookCsv = async (file: File): Promise<string> => {
  const formData = new FormData()
  formData.append('file', file)

  const result = await apiV2.POST('/phonebook-uploads', {
    body: { file: file.name },
    bodySerializer: () => formData,
  })
  return v.parse(UploadResponseSchema, unwrap(result)).uri
}
