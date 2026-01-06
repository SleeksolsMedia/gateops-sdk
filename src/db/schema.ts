import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

/**
 * Traffic logs table - stores all captured API requests/responses
 * 
 * TTL: 15 days (cleanup handled by SDK)
 */
export const trafficLogs = sqliteTable('gateops_traffic_logs', {
    id: integer('id').primaryKey({ autoIncrement: true }),

    // Unique identifier for request tracing
    trace_id: text('trace_id').notNull(),

    // Request info
    endpoint: text('endpoint').notNull(),
    method: text('method').notNull(),
    status: integer('status').notNull(),
    duration_ms: integer('duration_ms').notNull(),

    // Headers (JSON strings)
    req_headers: text('req_headers'),
    res_headers: text('res_headers'),

    // Bodies (JSON strings, sanitized, max 10KB each)
    req_body: text('req_body'),
    res_body: text('res_body'),

    // Additional context
    query_params: text('query_params'),
    ip_address: text('ip_address'),
    user_agent: text('user_agent'),

    // Timestamp (stored as Unix timestamp)
    created_at: integer('created_at', { mode: 'timestamp' }).notNull()
});

/**
 * Endpoints table - stores discovered routes for documentation
 * 
 * Updated on each app startup + when new routes are hit
 */
export const endpoints = sqliteTable('gateops_endpoints', {
    id: integer('id').primaryKey({ autoIncrement: true }),

    // Route identification (unique constraint on path + method)
    path: text('path').notNull(),
    method: text('method').notNull(),

    // Inferred request/response schema (JSON string)
    // Deep inference captures nested structures
    detected_schema: text('detected_schema'),

    // List of middleware names (JSON array)
    middleware_names: text('middleware_names'),

    // Last time this endpoint was hit
    last_seen: integer('last_seen', { mode: 'timestamp' }).notNull()
});

/**
 * Config table - key/value store for SDK configuration
 * 
 * Used for storing latency rules, custom settings, etc.
 */
export const config = sqliteTable('gateops_config', {
    // Unique key name
    key: text('key').primaryKey(),

    // Value as JSON string
    value: text('value').notNull(),

    // When this config was last updated
    updated_at: integer('updated_at', { mode: 'timestamp' })
});

// Export table types for Drizzle
export type TrafficLogInsert = typeof trafficLogs.$inferInsert;
export type TrafficLogSelect = typeof trafficLogs.$inferSelect;

export type EndpointInsert = typeof endpoints.$inferInsert;
export type EndpointSelect = typeof endpoints.$inferSelect;

export type ConfigInsert = typeof config.$inferInsert;
export type ConfigSelect = typeof config.$inferSelect;
