'use strict'

const globals = require('globals')

module.exports = [
  {
    ignores: [
      'node_modules/**',
      '_site/**',
      '_site-minified/**',
      '_site-final/**',
      'history/**',
      'snapshots/**',
      'data/**',
      'artifacts/**',
      'files (5)/**',
      '*.html',
      '*.patch',
      '*.pptx',
      '*.csv',
      '*.gz',
      '**/*.min.js',
      'sw.js',
      'workbench_dump.html',
      '.kilo/**',
      '.vscode/**',
    ],
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-constant-condition': ['warn', { checkLoops: false }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-redeclare': 'error',
      'no-var': 'off',
      eqeqeq: ['warn', 'smart'],
      'no-prototype-builtins': 'off',
      'no-useless-escape': 'off',
      'no-control-regex': 'off',
      'no-fallthrough': 'error',
      'no-self-assign': 'warn',
      'no-self-compare': 'warn',
      'no-unmodified-loop-condition': 'warn',
      'no-unused-private-class-members': 'warn',
      'require-atomic-updates': 'off',
    },
  },
  {
    files: ['cloudflare/**/*.mjs', '**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
]
