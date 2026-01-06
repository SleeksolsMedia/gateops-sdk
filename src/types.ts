import type { Request, Response, NextFunction } from 'express';

/**
 * Traffic log entry stored in database and sent to Panel
 */
export interface TrafficLog {
    id?: number;
    trace_id: string;
    endpoint: string;
    method: string;
    status: number;
    duration_ms: number;
    req_headers?: string;    // JSON string
    req_body?: string;       // JSON string (sanitized)
    res_headers?: string;    // JSON string
    res_body?: string;       // JSON string (sanitized)
    query_params?: string;   // JSON string
    ip_address?: string;
    user_agent?: string;
    created_at: Date;
}

/**
 * Discovered endpoint/route information
 */
export interface EndpointInfo {
    id?: number;
    path: string;
    method: string;
    detected_schema?: string;  // JSON string
    middleware_names?: string; // JSON array
    last_seen: Date;
}

/**
 * Configuration stored in database
 */
export interface ConfigEntry {
    key: string;
    value: string;  // JSON string
}

/**
 * GateOps SDK initialization options
 */
export interface GateOpsOptions {
    /**
     * Enable/disable the SDK (default: true)
     * Can also be set via GATEOPS_ENABLED env var
     */
    enabled?: boolean;

    /**
     * Custom database path (default: .gateops/data.sqlite)
     * Can also be set via GATEOPS_DB_PATH env var
     */
    dbPath?: string;

    /**
     * Buffer size before auto-flush (default: 50)
     */
    bufferSize?: number;

    /**
     * Buffer flush interval in ms (default: 10000)
     */
    flushInterval?: number;

    /**
     * Max body size to capture in bytes (default: 10KB)
     */
    maxBodySize?: number;

    /**
     * Additional fields to redact (merged with defaults)
     */
    sensitiveFields?: string[];

    /**
     * Paths to exclude from logging (e.g., ['/health', '/metrics'])
     */
    excludePaths?: string[];

    /**
     * Enable exposed routes for Panel queries (default: true)
     */
    exposeRoutes?: boolean;

    /**
     * Disable sending logs to Panel (local-only mode)
     */
    localOnly?: boolean;

    /**
     * Custom Panel URL (default: https://gateops.sleeksoulsmedia.com)
     */
    panelUrl?: string;
}

/**
 * Extended Express Request with GateOps context
 */
export interface GateOpsRequest extends Request {
    gateops?: {
        traceId: string;
        startTime: number;
    };
}

/**
 * Route layer from Express router stack
 */
export interface RouteLayer {
    name: string;
    handle: Function;
    regexp: RegExp;
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: RouteLayer[];
    };
    keys?: { name: string }[];
    path?: string;
}

/**
 * Express app with internal router access
 */
export interface ExpressApp {
    _router?: {
        stack: RouteLayer[];
    };
    use: Function;
    listen: Function;
}

/**
 * Panel API response for verification
 */
export interface VerifyResponse {
    success: boolean;
    message?: string;
    projectId?: string;
    projectName?: string;
}

/**
 * Panel API response for log submission
 */
export interface LogSubmitResponse {
    success: boolean;
    received: number;
    message?: string;
}

/**
 * Buffer state for disk persistence
 */
export interface BufferState {
    logs: TrafficLog[];
    savedAt: string;
    version: string;
}

/**
 * GateOps middleware function type
 */
export type GateOpsMiddleware = (
    req: Request,
    res: Response,
    next: NextFunction
) => void;
