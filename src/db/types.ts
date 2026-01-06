/**
 * GateOps SDK Database Types
 * 
 * Shared interfaces for multi-database adapter system
 */

// Supported database types
export type DatabaseType = 'postgres' | 'mysql' | 'mongodb' | 'sqlite';

// Database connection configuration
export interface DatabaseConfig {
    type: DatabaseType;
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
    url?: string;  // Full connection URL
    path?: string; // For SQLite file path
}

// Traffic log insert type
export interface TrafficLogInsert {
    trace_id: string;
    endpoint: string;
    method: string;
    status: number;
    duration_ms: number;
    req_headers?: string;
    res_headers?: string;
    req_body?: string;
    res_body?: string;
    query_params?: string;
    ip_address?: string;
    user_agent?: string;
    created_at: Date;
}

// Traffic log query result
export interface TrafficLog extends TrafficLogInsert {
    id: number | string;
}

// Log query options
export interface LogQueryOptions {
    limit?: number;
    offset?: number;
    endpoint?: string;
    method?: string;
    status?: number;
    startDate?: Date;
    endDate?: Date;
}

// Endpoint insert type
export interface EndpointInsert {
    path: string;
    method: string;
    detected_schema?: string;
    middleware_names?: string;
    last_seen: Date;
}

// Endpoint query result
export interface Endpoint extends EndpointInsert {
    id: number | string;
}

/**
 * Database Adapter Interface
 * 
 * All database adapters must implement this interface
 */
export interface DatabaseAdapter {
    readonly type: DatabaseType;
    readonly isConnected: boolean;

    // Lifecycle
    connect(): Promise<void>;
    disconnect(): Promise<void>;

    // Migrations
    runMigrations(): Promise<void>;

    // Traffic Logs
    insertLog(log: TrafficLogInsert): Promise<void>;
    insertLogs(logs: TrafficLogInsert[]): Promise<void>;
    getLogs(options?: LogQueryOptions): Promise<TrafficLog[]>;
    getLogCount(): Promise<number>;
    deleteLogs(olderThanDays: number): Promise<number>;

    // Endpoints
    upsertEndpoint(endpoint: EndpointInsert): Promise<void>;
    getEndpoints(): Promise<Endpoint[]>;

    // Config
    getConfig(key: string): Promise<string | null>;
    setConfig(key: string, value: string): Promise<void>;
}
