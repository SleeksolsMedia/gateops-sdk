/**
 * GateOps Auto-Inject Register
 * 
 * This module is loaded via Node.js -r flag to automatically
 * inject GateOps middleware into Express applications.
 * 
 * Usage:
 *   node -r gateops-core/register app.js
 * 
 * Or in package.json:
 *   "start": "node -r gateops-core/register app.js"
 */

import Module from 'module';
import { GateOpsOptions } from './types';
import createMiddleware from './middleware';
import { gateopsRouter } from './routes';
import { scanRoutes, syncRoutesToDatabase } from './scanner';
import { buffer } from './buffer';
import { getAdapter } from './db';
import { SDK_DEFAULTS } from './config';
import { sendEndpoints } from './sync';

// Check if auto-inject is enabled
const isEnabled = process.env.GATEOPS_ENABLED !== 'false';

if (!isEnabled) {
    console.log('[GateOps] Auto-inject disabled (GATEOPS_ENABLED=false)');
} else {
    console.log('[GateOps] Auto-inject enabled');

    // Store original require
    const originalRequire = (Module as any).prototype.require;

    // Track if we've already wrapped Express
    let expressWrapped = false;

    // Override require
    (Module as any).prototype.require = function (id: string) {
        const result = originalRequire.apply(this, arguments);

        // Only intercept 'express' module
        if (id === 'express' && !expressWrapped) {
            expressWrapped = true;
            return wrapExpress(result);
        }

        return result;
    };
}

/**
 * Wrap the Express module to auto-inject middleware
 */
function wrapExpress(express: any) {
    // Initialize database on first load
    getAdapter().catch(err => {
        console.warn('[GateOps] Database initialization deferred:', err.message);
    });

    // Create a proxy for the express function
    const wrappedExpress = function (...args: any[]) {
        const app = express(...args);

        // Auto-add GateOps middleware
        const middleware = createMiddleware({
            enabled: true,
            exposeRoutes: false // We'll add routes ourselves
        });

        // Add middleware as early as possible
        app.use(middleware);

        // Add exposed routes
        app.use(SDK_DEFAULTS.ROUTE_PREFIX, gateopsRouter);

        // Mark app as GateOps-enabled
        app._gateopsEnabled = true;
        app._gateopsRoutesRegistered = true;

        // Wrap app.listen to auto-scan routes
        const originalListen = app.listen.bind(app);
        app.listen = function (...listenArgs: any[]) {
            // Scan routes before starting server
            setTimeout(async () => {
                try {
                    const routes = scanRoutesFromApp(app);
                    console.log(`[GateOps] Discovered ${routes.length} routes`);

                    // Sync to database
                    await syncRoutesToDatabase(routes);

                    // Send to Panel if credentials are set
                    const username = process.env.GATEOPS_USERNAME;
                    const apiKey = process.env.GATEOPS_API_KEY;
                    if (username && apiKey) {
                        await sendEndpoints(routes, username, apiKey);
                    }
                } catch (error) {
                    console.warn('[GateOps] Route scanning failed:', error);
                }
            }, 100);

            return originalListen(...listenArgs);
        };

        console.log('[GateOps] Middleware auto-injected into Express app');
        return app;
    };

    // Copy all properties from original express
    Object.keys(express).forEach(key => {
        (wrappedExpress as any)[key] = express[key];
    });

    // Copy prototype
    wrappedExpress.prototype = express.prototype;

    // Important: Copy static methods like express.Router, express.json, etc.
    wrappedExpress.Router = express.Router;
    wrappedExpress.json = express.json;
    wrappedExpress.urlencoded = express.urlencoded;
    wrappedExpress.static = express.static;
    wrappedExpress.raw = express.raw;
    wrappedExpress.text = express.text;

    return wrappedExpress;
}

/**
 * Scan routes from an Express app
 */
function scanRoutesFromApp(app: any) {
    const routes: any[] = [];

    if (!app._router) {
        return routes;
    }

    traverseStack(app._router.stack, '', routes);
    return routes;
}

/**
 * Recursively traverse router stack
 */
function traverseStack(stack: any[], basePath: string, routes: any[]) {
    for (const layer of stack) {
        if (layer.route) {
            const routePath = joinPaths(basePath, layer.route.path);
            const methods = Object.keys(layer.route.methods)
                .filter(m => layer.route.methods[m])
                .map(m => m.toUpperCase());

            for (const method of methods) {
                // Skip GateOps internal routes
                if (!routePath.includes('.well-known/gateops')) {
                    routes.push({
                        path: normalizePath(routePath),
                        method,
                        last_seen: new Date()
                    });
                }
            }
        } else if (layer.name === 'router' && layer.handle) {
            const routerPath = getLayerPath(layer);
            if (layer.handle.stack) {
                traverseStack(layer.handle.stack, joinPaths(basePath, routerPath), routes);
            }
        }
    }
}

function getLayerPath(layer: any): string {
    if (layer.path) return layer.path;
    if (layer.regexp) {
        const match = layer.regexp.toString().match(/^\/\^(.*?)\\\//);
        if (match) return match[1].replace(/\\\//g, '/');
    }
    return '';
}

function joinPaths(base: string, path: string): string {
    if (!base) return path;
    if (!path) return base;
    const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return normalizedBase + normalizedPath;
}

function normalizePath(path: string): string {
    return path.replace(/:(\w+)/g, '{$1}');
}

// Register shutdown handlers
process.on('SIGINT', () => buffer.shutdown());
process.on('SIGTERM', () => buffer.shutdown());

// Export for potential direct usage
export { wrapExpress };
