import type { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { GateOpsOptions, GateOpsRequest, TrafficLog } from './types';
import { SDK_DEFAULTS } from './config';
import { buffer } from './buffer';
import { sanitize, safeStringify, sanitizeHeaders } from './sanitizer';
import { getAdapter } from './db';

/**
 * GateOps Express Middleware
 * 
 * Captures request/response cycles for API observability.
 * 
 * Features:
 * - Generates unique trace ID for each request
 * - Captures request body, headers, query params
 * - Intercepts response body
 * - Measures request duration
 * - Sanitizes sensitive data
 * - Buffers logs for batch processing
 */
export function createMiddleware(options: GateOpsOptions = {}) {
    // Check if SDK is enabled
    const isEnabled = options.enabled ??
        (process.env.GATEOPS_ENABLED !== 'false');

    // Return no-op middleware if disabled
    if (!isEnabled) {
        return (_req: Request, _res: Response, next: NextFunction) => {
            next();
        };
    }

    // Initialize database asynchronously
    getAdapter().catch(err => {
        console.warn('[GateOps] Database initialization deferred:', err.message);
    });

    // Initialize buffer
    buffer.initialize({
        maxSize: options.bufferSize || SDK_DEFAULTS.BUFFER_MAX_SIZE,
        intervalMs: options.flushInterval || SDK_DEFAULTS.BUFFER_FLUSH_INTERVAL,
        localOnly: options.localOnly,
        username: process.env.GATEOPS_USERNAME,
        apiKey: process.env.GATEOPS_API_KEY
    });

    // Excluded paths
    const excludePaths = new Set([
        ...(options.excludePaths || []),
        SDK_DEFAULTS.ROUTE_PREFIX, // Don't log our own routes
        '/.well-known/gateops'
    ]);

    // Max body size
    const maxBodySize = options.maxBodySize || SDK_DEFAULTS.MAX_BODY_SIZE;

    // Custom sensitive fields
    const sensitiveFields = options.sensitiveFields || [];

    return function gateopsMiddleware(
        req: Request,
        res: Response,
        next: NextFunction
    ) {
        // Skip excluded paths
        if (shouldExclude(req.path, excludePaths)) {
            return next();
        }

        // Generate trace ID
        const traceId = uuidv4();
        const startTime = Date.now();

        // Attach GateOps context to request
        (req as GateOpsRequest).gateops = {
            traceId,
            startTime
        };

        // Capture response body
        const chunks: Buffer[] = [];
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);

        // Override res.write
        res.write = function (
            chunk: any,
            encodingOrCallback?: BufferEncoding | ((error: Error | null | undefined) => void),
            callback?: (error: Error | null | undefined) => void
        ): boolean {
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }

            // Handle overloaded signatures
            if (typeof encodingOrCallback === 'function') {
                return originalWrite(chunk, encodingOrCallback);
            }
            return originalWrite(chunk, encodingOrCallback, callback);
        };

        // Override res.end
        res.end = function (
            chunk?: any,
            encodingOrCallback?: BufferEncoding | (() => void),
            callback?: () => void
        ): Response {
            // Capture final chunk
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }

            // Calculate duration
            const duration = Date.now() - startTime;

            // Get response body
            const responseBody = Buffer.concat(chunks).toString('utf-8');

            // Create log entry
            const log = createLogEntry(
                req,
                res,
                traceId,
                duration,
                responseBody,
                maxBodySize,
                sensitiveFields
            );

            // Push to buffer
            buffer.push(log);

            // Call original end
            if (typeof encodingOrCallback === 'function') {
                return originalEnd(chunk, encodingOrCallback);
            }
            return originalEnd(chunk, encodingOrCallback, callback);
        };

        next();
    };
}

/**
 * Check if a path should be excluded from logging
 */
function shouldExclude(path: string, excludePaths: Set<string>): boolean {
    // Direct match
    if (excludePaths.has(path)) {
        return true;
    }

    // Prefix match for GateOps routes
    for (const excluded of excludePaths) {
        if (path.startsWith(excluded)) {
            return true;
        }
    }

    return false;
}

/**
 * Create a sanitized log entry from request/response
 */
function createLogEntry(
    req: Request,
    res: Response,
    traceId: string,
    duration: number,
    responseBody: string,
    maxBodySize: number,
    sensitiveFields: string[]
): TrafficLog {
    // Parse and sanitize request body
    let reqBody: unknown = req.body;
    if (typeof reqBody === 'object') {
        reqBody = sanitize(reqBody, maxBodySize, sensitiveFields);
    }

    // Parse and sanitize response body
    let resBody: unknown;
    try {
        resBody = JSON.parse(responseBody);
        resBody = sanitize(resBody, maxBodySize, sensitiveFields);
    } catch {
        // Not JSON, truncate if too long
        resBody = responseBody.length > maxBodySize
            ? responseBody.substring(0, maxBodySize) + '...[truncated]'
            : responseBody;
    }

    // Get client IP
    const ip = req.ip ||
        req.headers['x-forwarded-for']?.toString().split(',')[0] ||
        req.socket?.remoteAddress ||
        'unknown';

    return {
        trace_id: traceId,
        endpoint: req.path,
        method: req.method,
        status: res.statusCode,
        duration_ms: duration,
        req_headers: safeStringify(sanitizeHeaders(req.headers as Record<string, string>)),
        res_headers: safeStringify(sanitizeHeaders(res.getHeaders() as Record<string, string>)),
        req_body: safeStringify(reqBody, maxBodySize),
        res_body: safeStringify(resBody, maxBodySize),
        query_params: safeStringify(req.query),
        ip_address: ip,
        user_agent: req.headers['user-agent'],
        created_at: new Date()
    };
}

export default createMiddleware;
