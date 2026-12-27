import { beforeEach, expect, it, vi } from 'vitest';

import { forgetAll, rememberFor, REMEMBER_MS } from './short-memory';

beforeEach(forgetAll);

it('asks once per person within the time, again after it', async () => {
  const ask = vi.fn(async () => ({ data: 1, error: null }));
  await Promise.all([rememberFor('a', ask, 0), rememberFor('a', ask, 5)]);
  expect(ask).toHaveBeenCalledTimes(1);
  await rememberFor('b', ask, 5);
  await rememberFor('a', ask, REMEMBER_MS + 1);
  expect(ask).toHaveBeenCalledTimes(3);
});

it('never keeps an error', async () => {
  const ask = vi.fn(async () => ({ data: null, error: { message: 'down' } }));
  await rememberFor('a', ask, 0);
  await Promise.resolve();
  await rememberFor('a', ask, 1);
  expect(ask).toHaveBeenCalledTimes(2);
});
