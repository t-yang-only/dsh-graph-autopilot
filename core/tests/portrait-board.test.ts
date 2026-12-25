import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardWidthTier, isSingleVersionTier } from '../../dsh-graph-host/lib/client/narrow-width.js';

test('实测768px竖屏的708px面板改用纵向；宽屏及未测量安全保留原布局', () => {
  assert.equal(boardWidthTier(708, 906), 'single');
  assert.equal(isSingleVersionTier(708, 906), true);
  assert.equal(boardWidthTier(1120, 880), 'wide');
  assert.equal(boardWidthTier(708, 500), 'wide', 'landscape with enough width retains the table');
  assert.equal(boardWidthTier(900, 1100), 'wide', 'wide boards retain all lanes');
  assert.equal(boardWidthTier(460, null), 'single');
  assert.equal(boardWidthTier(708, null), 'wide');
  assert.equal(boardWidthTier(Infinity, 1000), 'wide');
  assert.equal(boardWidthTier(708, 708), 'wide');
});
