/**
 * GateOps SDK - Lightweight API Observability for Express.js
 * 
 * @packageDocumentation
 * 
 * @example
 * ```typescript
 * import gateops from 'gateops-core';
 * 
 * const app = express();
 * 
 * // Initialize GateOps middleware
 * app.use(gateops.init());
 * 
 * // Your routes...
 * app.get('/api/users', (req, res) => { ... });
 * 
 * app.listen(3000);
 * ```
 */

import { Express } from 'express';
import createMiddleware from './middleware';
import { gateopsRouter } from './routes';
import { scanRoutes, syncRoutesToDatabase } from './scanner';
import { SDK_DEFAULTS } from './config';
import { GateOpsOptions, ExpressApp } from './types';
import { buffer } from './buffer';
import { sendEndpoints } from './sync';

// Track if routes have been scanned
let routesScanned = false;

/**
 * Initialize GateOps SDK
 * 
 * Returns an Express middleware that captures all API traffic.
 * 
 * @param options - Configuration options
 * @returns Express middleware function
 * 
 * @example
 * ```typescript
 * // Basic usage
 * app.use(gateops.init());
 * 
 * // With options
 * app.use(gateops.init({
 *   excludePaths: ['/health', '/metrics'],
 *   sensitiveFields: ['customSecret'],
 *   localOnly: true // Don't send to Panel
 * }));
 * ```
 */
function init(options: GateOpsOptions = {}) {
    const middleware = createMiddleware(options);

    // Return wrapped middleware that also mounts routes
    return function gateopsInit(req: any, res: any, next: any) {
        // Mount exposed routes on first request (if enabled)
        if (options.exposeRoutes !== false && req.app && !req.app._gateopsRoutesRegistered) {
            req.app.use(SDK_DEFAULTS.ROUTE_PREFIX, gateopsRouter);
            req.app._gateopsRoutesRegistered = true;
        }

        return middleware(req, res, next);
    };
}

/**
 * Scan and register all routes from an Express app
 * 
 * Call this after all routes are registered, typically
 * right before `app.listen()`.
 * 
 * @param app - Express application instance
 * 
 * @example
 * ```typescript
 * // Register routes first
 * app.use('/api', apiRouter);
 * 
 * // Then scan
 * gateops.scan(app);
 * 
 * app.listen(3000);
 * ```
 */
async function scan(app: Express): Promise<void> {
    if (routesScanned) {
        return;
    }

    const routes = scanRoutes(app as unknown as ExpressApp);

    if (routes.length === 0) {
        console.warn('[GateOps] No routes found. Make sure to call scan() after registering routes.');
        return;
    }

    console.log(`[GateOps] Discovered ${routes.length} routes`);

    // Sync to local database
    await syncRoutesToDatabase(routes);

    // Send to Panel (if credentials are set)
    const username = process.env.GATEOPS_USERNAME;
    const apiKey = process.env.GATEOPS_API_KEY;

    if (username && apiKey) {
        await sendEndpoints(routes, username, apiKey);
    }

    routesScanned = true;
}

/**
 * Manually flush the log buffer
 * 
 * Useful for testing or before graceful shutdown.
 */
async function flush(): Promise<void> {
    await buffer.flush();
}

/**
 * Shutdown GateOps SDK
 * 
 * Call this before application exit for graceful shutdown.
 */
function shutdown(): void {
    buffer.shutdown();
}

// Main export object
const gateops = {
    init,
    scan,
    flush,
    shutdown
};

// Exports
export default gateops;
export { init, scan, flush, shutdown };

// Export types
export type { GateOpsOptions, TrafficLog, EndpointInfo } from './types';

// Export utilities for advanced usage
export { sanitize, safeStringify, sanitizeHeaders } from './sanitizer';
export { getAdapter, closeDatabase, isConnected, getDatabaseType, getAdapterTypeName } from './db';
export { scanRoutes, syncRoutesToDatabase, getEndpointsFromDb } from './scanner';
export { verifyCredentials, sendLogs, sendEndpoints } from './sync';
export { buffer } from './buffer';
export { gateopsRouter } from './routes';
export { SDK_DEFAULTS, PANEL_ENDPOINTS, getPanelUrl } from './config';

