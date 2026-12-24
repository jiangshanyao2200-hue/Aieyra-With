/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { appPath } from '@/lib/app-path'

export type AieyraHomeMetrics = {
  active_users: string
  cache_hit_rate: string
  first_token: string
  success_rate: string
  total_tokens: string
  total_tokens_exact?: string
  service_started_at?: number
  requests?: number
  input_tokens?: number
  output_tokens?: number
  first_request_at: number
  measured_at?: number
  valid_until: number
}

type AieyraHomeMetricsResponse = {
  success: boolean
  message?: string
  data?: unknown
}

const EMPTY_AIEYRA_HOME_METRICS: AieyraHomeMetrics = {
  active_users: '--',
  cache_hit_rate: '--',
  first_token: '--',
  success_rate: '--',
  total_tokens: '--',
  first_request_at: 0,
  valid_until: 0,
}

const ACTIVE_USERS_PATTERN = /^(?:--|0|[1-9]\d{0,2}(?:,\d{3}){0,5})$/
const PERCENT_PATTERN = /^(?:--|(?:100(?:\.0)?|(?:0|[1-9]\d?)(?:\.\d)?)%)$/
const LATENCY_PATTERN =
  /^(?:--|(?:0|[1-9]\d{0,5})ms|(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?s)$/
const TOKEN_COUNT_PATTERN =
  /^(?:--|0|[1-9]\d{0,2}(?:,\d{3}){0,5}|(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?[KMB])$/
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeMetricText(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || value.length > 24 || !pattern.test(value)) {
    return '--'
  }
  return value
}

function parseAieyraHomeMetrics(value: unknown): AieyraHomeMetrics {
  if (!isRecord(value)) return EMPTY_AIEYRA_HOME_METRICS

  const ttlSeconds = value.ttl_seconds
  const updatedAt = value.updated_at
  if (
    typeof ttlSeconds !== 'number' ||
    !Number.isSafeInteger(ttlSeconds) ||
    ttlSeconds < 60 ||
    ttlSeconds > 3600 ||
    typeof updatedAt !== 'string' ||
    updatedAt.length > 40 ||
    !ISO_TIMESTAMP_PATTERN.test(updatedAt)
  ) {
    return EMPTY_AIEYRA_HOME_METRICS
  }

  const updatedAtMs = Date.parse(updatedAt)
  const now = Date.now()
  if (
    !Number.isFinite(updatedAtMs) ||
    updatedAtMs > now + 5 * 60 * 1000 ||
    now - updatedAtMs > ttlSeconds * 2 * 1000
  ) {
    return EMPTY_AIEYRA_HOME_METRICS
  }

  return {
    measured_at: Math.floor(updatedAtMs / 1000),
    valid_until: updatedAtMs + ttlSeconds * 2 * 1000,
    active_users: safeMetricText(value.active_users, ACTIVE_USERS_PATTERN),
    cache_hit_rate: safeMetricText(value.cache_hit_rate, PERCENT_PATTERN),
    first_token: safeMetricText(value.first_token, LATENCY_PATTERN),
    success_rate: safeMetricText(value.success_rate, PERCENT_PATTERN),
    total_tokens: safeMetricText(value.total_tokens, TOKEN_COUNT_PATTERN),
    total_tokens_exact:
      typeof value.total_tokens_exact === 'string' &&
      /^(?:0|[1-9]\d{0,18})$/.test(value.total_tokens_exact)
        ? value.total_tokens_exact
        : undefined,
    service_started_at: metricCount(value.service_started_at),
    requests: metricCount(value.requests),
    input_tokens: metricCount(value.input_tokens),
    output_tokens: metricCount(value.output_tokens),
    first_request_at:
      typeof value.first_request_at === 'number' &&
      Number.isSafeInteger(value.first_request_at) &&
      value.first_request_at > 0 &&
      value.first_request_at <= Math.floor(now / 1000) + 5 * 60
        ? value.first_request_at
        : 0,
  }
}

function hasAieyraHomeMetrics(value: AieyraHomeMetrics): boolean {
  return (
    value.active_users !== '--' ||
    value.total_tokens !== '--' ||
    value.total_tokens_exact !== undefined ||
    value.first_request_at > 0 ||
    !!value.service_started_at
  )
}

function metricCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

export async function getAieyraHomeMetrics(
  signal?: AbortSignal
): Promise<AieyraHomeMetrics> {
  // The server caches a bounded last-good result. A failed refresh must not
  // fetch the retired static snapshot or replace a still-valid UI sample.
  const response = await fetch(appPath('/api/aieyra/home-metrics'), {
    cache: 'no-store',
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (response.ok) {
    const payload = (await response.json()) as AieyraHomeMetricsResponse
    if (payload?.success && payload.data) {
      const metrics = parseAieyraHomeMetrics(payload.data)
      if (hasAieyraHomeMetrics(metrics)) return metrics
    }
  }
  throw new Error('Aieyra home metrics are unavailable')
}
