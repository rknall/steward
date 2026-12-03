'use strict';

var t = require('../runner');
var config = require('../../.eslintrc.json');

// Without "root" ESLint merges the configs of parent directories. A checkout
// nested in another checkout (such as .claude/worktrees/<name>/) would then
// inherit the parent's ignore base and skip every file as a dot directory.
t.test('eslint config is root so nested checkouts do not inherit a parent config', function () {
    t.assert.strictEqual(config.root, true);
});

// The ignore set is what keeps build output, tests and dependencies out of the
// lint run, so a root-flag edit must not drop any of these entries.
t.test('eslint config still ignores build, tests and node_modules', function () {
    var ignored = config.ignorePatterns || [];
    t.assert.ok(ignored.indexOf('build/') !== -1);
    t.assert.ok(ignored.indexOf('tests/') !== -1);
    t.assert.ok(ignored.indexOf('node_modules/') !== -1);
});
