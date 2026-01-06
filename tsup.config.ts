import { defineConfig, Options } from 'tsup';

const commonConfig: Options = {
    splitting: false,
    sourcemap: true,
    minify: false,
    treeshake: true,
    external: ['express', 'better-sqlite3']
};

export default defineConfig([
    // Main library build
    {
        ...commonConfig,
        entry: ['src/index.ts'],
        format: ['cjs', 'esm'],
        dts: true,
        clean: true,
        outDir: 'dist'
    },
    // Register module for auto-inject (node -r flag)
    {
        ...commonConfig,
        entry: ['src/register.ts'],
        format: ['cjs'],
        outDir: 'dist',
        clean: false
    },
    // CLI build (CJS only)
    {
        ...commonConfig,
        entry: ['src/bin/gateops-init.ts'],
        format: ['cjs'],
        outDir: 'dist/bin',
        clean: false,
        onSuccess: async () => {
            // Add shebang to CLI file
            const fs = await import('fs');
            const path = await import('path');
            const cliPath = path.join(process.cwd(), 'dist/bin/gateops-init.js');
            const content = fs.readFileSync(cliPath, 'utf-8');
            if (!content.startsWith('#!/usr/bin/env node')) {
                fs.writeFileSync(cliPath, '#!/usr/bin/env node\n' + content);
            }
        }
    }
]);
