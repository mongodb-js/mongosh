const { fixCygwinPath } = require('@mongodb-js/eslint-config-mongosh/utils');

module.exports = {
  root: true,
  extends: ['@mongodb-js/eslint-config-mongosh'],
  parserOptions: {
    tsconfigRootDir: fixCygwinPath(__dirname),
    project: ['./tsconfig-lint.json'],
  },
  overrides: [
    {
      files: ['**/*.js', '**/*.ts'],
      rules: {
        'no-console': 0,
      },
    },
    {
      // Node.js runs these scripts directly by stripping their types.
      files: ['scripts/*.mts'],
      parser: '@typescript-eslint/parser',
      parserOptions: { sourceType: 'module', project: null },
      rules: {
        'no-console': 0,
      },
    },
  ],
};
