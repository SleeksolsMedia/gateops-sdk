/**
 * GateOps SDK Database Factory
 * 
 * Auto-detects database type and returns the appropriate adapter
 */

import { DatabaseAdapter, DatabaseConfig, DatabaseType } from './types';
import { resolveDatabaseConfig, getDatabaseTypeName } from './connection';
import { SQLiteAdapter } from './adapters/sqlite';
import { PostgresAdapter } from './adapters/postgres';
import { MySQLAdapter } from './adapters/mysql';
import { MongoDBAdapter } from './adapters/mongodb';

// Singleton adapter instance
let adapter: DatabaseAdapter | null = null;
let adapterConfig: DatabaseConfig | null = null;

/**
 * Create a database adapter for the given config
 */
function createAdapter(config: DatabaseConfig): DatabaseAdapter {
  switch (config.type) {
    case 'postgres':
      return new PostgresAdapter(config);
    case 'mysql':
      return new MySQLAdapter(config);
    case 'mongodb':
      return new MongoDBAdapter(config);
    case 'sqlite':
    default:
      return new SQLiteAdapter(config);
  }
}

/**
 * Get the database adapter (singleton)
 * 
 * Auto-detects database type from environment variables
 */
export async function getAdapter(): Promise<DatabaseAdapter> {
  if (adapter && adapter.isConnected) {
    return adapter;
  }

  // Resolve config from environment
  const config = resolveDatabaseConfig();
  adapterConfig = config;

  // Create appropriate adapter
  adapter = createAdapter(config);

  // Connect and run migrations
  await adapter.connect();
  await adapter.runMigrations();

  return adapter;
}

/**
 * Get adapter config (for display purposes)
 */
export function getAdapterConfig(): DatabaseConfig | null {
  return adapterConfig;
}

/**
 * Get adapter type name
 */
export function getAdapterTypeName(): string {
  if (!adapterConfig) return 'Not configured';
  return getDatabaseTypeName(adapterConfig.type);
}

/**
 * Initialize database with specific config (for manual setup)
 */
export async function initializeDatabase(config: DatabaseConfig): Promise<DatabaseAdapter> {
  // If already connected with same config, return existing
  if (adapter && adapter.isConnected && adapterConfig?.type === config.type) {
    return adapter;
  }

  // Disconnect existing
  if (adapter) {
    await adapter.disconnect();
  }

  // Create new adapter
  adapterConfig = config;
  adapter = createAdapter(config);

  // Connect and run migrations
  await adapter.connect();
  await adapter.runMigrations();

  return adapter;
}

/**
 * Close database connection
 */
export async function closeDatabase(): Promise<void> {
  if (adapter) {
    await adapter.disconnect();
    adapter = null;
    adapterConfig = null;
  }
}

/**
 * Check if database is connected
 */
export function isConnected(): boolean {
  return adapter?.isConnected || false;
}

/**
 * Get current database type
 */
export function getDatabaseType(): DatabaseType | null {
  return adapterConfig?.type || null;
}

// Re-export types and utilities
export * from './types';
export { resolveDatabaseConfig, parseDatabaseUrl, getDatabaseTypeName } from './connection';

// Legacy exports for backward compatibility
export { getAdapter as getDatabase };
export { closeDatabase as closeDatabaseConnection };
