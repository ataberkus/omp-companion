import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {output, renderProtocol, headers, renderHeaders} from '../scripts/ios-protocol.mjs';

test('Swift client uses the current wire schema and response examples', () => {
 assert.equal(readFileSync(headers, 'utf8').replaceAll('\r\n', '\n'), renderHeaders(), 'Run node scripts/ios-protocol.mjs');
 assert.equal(readFileSync(output, 'utf8').replaceAll('\r\n', '\n'), renderProtocol(), 'Run node scripts/ios-protocol.mjs');
});
