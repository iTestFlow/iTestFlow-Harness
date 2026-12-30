// Positive compile-only call sites for the existing starter utility.
import { expectToContain, expectNotToContain, expectToContainEqual, expectToBeOneOf, expectToHaveLength } from './starter/utils/Expects.js';

export function collectionCompatibility(actualStatus: string, textOrStatuses: string | readonly string[]): void {
  const mutable = ['ACTIVE', 'PENDING'];
  const readonlyStatuses: readonly string[] = mutable;
  const allowedStatuses = ['ACTIVE', 'PENDING'] as const;
  const frozen = Object.freeze([{ id: 1 }, { id: 2 }]);
  const mixed: readonly (string | number)[] = ['ACTIVE', 1];

  expectToContain('mutable status list', mutable, 'ACTIVE');
  expectToContain('readonly status list', readonlyStatuses, 'ACTIVE');
  expectToContain('status text', 'ACTIVE', 'ACT');
  expectToContain<string>('string or collection', textOrStatuses, 'ACTIVE');
  expectNotToContain('mutable status list', mutable, 'DELETED');
  expectNotToContain('readonly literal statuses', allowedStatuses, 'DELETED');
  expectNotToContain<string>('string or collection', textOrStatuses, 'DELETED');
  expectNotToContain('status text', 'ACTIVE', 'DELETED');
  expectToContainEqual('mutable rows', [{ id: 1 }], { id: 1 });
  expectToContainEqual('frozen rows', frozen, { id: 1 });
  expectToContain<string | number>('mixed list', mixed, 1);
  expectToContainEqual<string | number>('mixed entries', mixed, 'ACTIVE');
  expectToBeOneOf('status', actualStatus, mutable);
  expectToBeOneOf('status', actualStatus, allowedStatuses);
  expectToHaveLength('mutable statuses', mutable, 2);
  expectToHaveLength('readonly statuses', readonlyStatuses, 2);
  expectToHaveLength('frozen rows', frozen, 2, 'row');
  expectToHaveLength('status text', 'ACTIVE', 6);
}
