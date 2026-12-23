import { Option } from 'effect';
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { getSessionStorageId } from '~/.server/data/session-storage';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { deleteSessionStorage, touchSessionStorage } from '~/.server/routes/data/session-storage';
import { ExpressSession, NoopSession } from '~/.server/web/session';
import type { SessionKey } from '~/.server/web/session';

vi.mock(import('~/.server/routes/data/session-storage'), () => ({
  deleteSessionStorage: vi.fn().mockResolvedValue(undefined),
  touchSessionStorage: vi.fn().mockResolvedValue(undefined),
}));

describe('Session', () => {
  describe('ExpressSession', () => {
    let mockLogger: MockProxy<Logger>;
    let mockRequest: Pick<Request, 'session'>;

    beforeEach(() => {
      mockLogger = mock<Logger>();

      vi.mocked(createLogger).mockReturnValue(mockLogger);
      vi.mocked(deleteSessionStorage).mockClear();
      vi.mocked(touchSessionStorage).mockClear();
      mockRequest = {
        session: {
          cookie: mock<Request['session']['cookie']>(),
          destroy: vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(undefined)),
          id: 'mockSessionId',
          regenerate: vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(undefined)),
          reload: vi.fn(),
          resetMaxAge: vi.fn(),
          save: vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(undefined)),
          touch: vi.fn(),
        },
      };
    });

    it('should initialize correctly', () => {
      const session = new ExpressSession(mockRequest);
      expect(session.id).toBe('mockSessionId');
    });

    describe('has', () => {
      it('should return true if key exists', () => {
        mockRequest.session.key = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.has('key' as SessionKey)).toBe(true);
      });

      it('should return false if key does not exist', () => {
        const session = new ExpressSession(mockRequest);
        expect(session.has('key' as SessionKey)).toBe(false);
      });

      it('should return false if key is reserved', () => {
        const session = new ExpressSession(mockRequest);
        expect(session.has('id' as SessionKey)).toBe(false);
      });

      it('should sanitize the key', () => {
        mockRequest.session['_sanitized_key___$__'] = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.has(' sanitized key!@#$%^' as SessionKey)).toBe(true);
      });
    });

    describe('find', () => {
      it('should return the value if key exists', () => {
        mockRequest.session.key = 'value';
        const session = new ExpressSession(mockRequest);
        expect(Option.getOrThrow(session.find('key' as SessionKey))).toBe('value');
      });

      it.each([null, undefined])('should preserve a present key with a nullish value [%s]', (value) => {
        mockRequest.session['originalId'] = value;
        const session = new ExpressSession(mockRequest);
        const result = session.find('originalId');

        expect(Option.isSome(result)).toBe(true);
        expect(Option.getOrThrow(result)).toBe(value);
      });

      it('should return undefined if key does not exist', () => {
        const session = new ExpressSession(mockRequest);
        expect(Option.isNone(session.find('key' as SessionKey))).toBe(true);
      });

      it('should sanitize the key', () => {
        mockRequest.session['_sanitized_key___$__'] = 'value';
        const session = new ExpressSession(mockRequest);
        expect(Option.getOrThrow(session.find(' sanitized key!@#$%^' as SessionKey))).toBe('value');
      });
    });

    describe('get', () => {
      it('should return the value if key exists', () => {
        mockRequest.session.key = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.get('key' as SessionKey)).toBe('value');
      });

      it('should throw an error if key does not exist', () => {
        const session = new ExpressSession(mockRequest);
        expect(() => session.get('key' as SessionKey)).toThrowError('Required active-session key absent.');
      });

      it('should sanitize the key', () => {
        mockRequest.session['_sanitized_key___$__'] = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.get(' sanitized key!@#$%^' as SessionKey)).toBe('value');
      });
    });

    describe('set', () => {
      it('should set the value and call save', () => {
        const session = new ExpressSession(mockRequest);
        session.set('key' as SessionKey, 'value');
        expect(mockRequest.session.key).toBe('value');
      });

      it('should sanitize the key', () => {
        const session = new ExpressSession(mockRequest);
        session.set(' sanitized key!@#$%^' as SessionKey, 'value');
        expect(mockRequest.session['_sanitized_key___$__']).toBe('value');
      });
    });

    describe('unset', () => {
      it('should unset the value and call save', () => {
        mockRequest.session.key = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.unset('key' as SessionKey)).toBe(true);
      });

      it('should return false if key does not exist', () => {
        const session = new ExpressSession(mockRequest);
        expect(session.unset('key' as SessionKey)).toBe(false);
        expect(mockRequest.session.save).not.toHaveBeenCalled();
      });

      it('should sanitize the key', () => {
        mockRequest.session._sanitized_key___$__ = 'value';
        const session = new ExpressSession(mockRequest);
        expect(session.unset(' sanitized key!@#$%^' as SessionKey)).toBe(true);
        expect(mockRequest.session['_sanitized_key___$__']).toBeUndefined();
      });
    });

    describe('initialize', () => {
      it('marks an empty session with an initialization timestamp', () => {
        vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
        const session = new ExpressSession(mockRequest);
        session.initialize();
        expect(mockRequest.session.__initializedAt).toBe('2026-07-01T00:00:00Z');
      });

      it('does not modify a session that already has data', () => {
        mockRequest.session.originalId = 'original-session-id';
        const session = new ExpressSession(mockRequest);
        session.initialize();
        expect(mockRequest.session.__initializedAt).toBeUndefined();
      });
    });

    describe('destroy', () => {
      it('should destroy the session and delete session storage', async () => {
        const session = new ExpressSession(mockRequest);
        await session.destroy();
        expect(deleteSessionStorage).toHaveBeenCalledWith('mockSessionId');
        expect(mockRequest.session.destroy).toHaveBeenCalledOnce();
      });

      it('deletes the preserved originalId when the session was rotated during re-auth', async () => {
        mockRequest.session.originalId = 'original-session-id';
        const session = new ExpressSession(mockRequest);
        expect(getSessionStorageId(session)).toBe('original-session-id');

        await session.destroy();

        expect(deleteSessionStorage).toHaveBeenCalledWith('original-session-id');
        expect(mockRequest.session.destroy).toHaveBeenCalledOnce();
      });

      it('unregisters an authenticated session from AuthSessionIndex after destruction', async () => {
        const authSessionIndex = mock<AuthSessionIndex>();
        authSessionIndex.unregisterSession.mockResolvedValue(undefined);
        mockRequest.session.idToken = { sub: 'user-123', sid: 'sid-abc' };
        const session = new ExpressSession(mockRequest, authSessionIndex);

        await session.destroy();

        expect(authSessionIndex.unregisterSession).toHaveBeenCalledExactlyOnceWith({
          sessionId: 'mockSessionId',
          sub: 'user-123',
          sid: 'sid-abc',
        });
      });

      it('does not fail destroy when AuthSessionIndex.unregisterSession rejects', async () => {
        const authSessionIndex = mock<AuthSessionIndex>();
        authSessionIndex.unregisterSession.mockRejectedValue(new Error('redis blip'));
        mockRequest.session.idToken = { sub: 'user-123', sid: 'sid-abc' };
        const session = new ExpressSession(mockRequest, authSessionIndex);

        await expect(session.destroy()).resolves.toBeUndefined();
      });

      it('captures the storage ID before express-session synchronously removes req.session', async () => {
        mockRequest.session.originalId = 'original-session-id';
        mockRequest.session.destroy = vi.fn().mockImplementation((callback: (err: unknown) => void) => {
          Reflect.deleteProperty(mockRequest, 'session');
          callback(undefined);
        });
        vi.mocked(deleteSessionStorage).mockImplementationOnce(async () => {
          await Promise.resolve();
        });

        const session = new ExpressSession(mockRequest);
        await expect(session.destroy()).resolves.toBeUndefined();

        expect(deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('original-session-id');
      });
    });

    describe('regenerate', () => {
      it('unregisters the previous authenticated session from AuthSessionIndex on regenerate', async () => {
        const authSessionIndex = mock<AuthSessionIndex>();
        authSessionIndex.unregisterSession.mockResolvedValue(undefined);
        mockRequest.session.idToken = { sub: 'user-123', sid: 'old-sid' };
        const session = new ExpressSession(mockRequest, authSessionIndex);

        await session.regenerate({ preserveOriginalId: true });

        expect(authSessionIndex.unregisterSession).toHaveBeenCalledExactlyOnceWith({
          sessionId: 'mockSessionId',
          sub: 'user-123',
          sid: 'old-sid',
        });
      });

      it('should regenerate the session and delete previous session storage', async () => {
        const session = new ExpressSession(mockRequest);
        await session.regenerate();
        expect(deleteSessionStorage).toHaveBeenCalledWith('mockSessionId');
        expect(mockRequest.session.regenerate).toHaveBeenCalledOnce();
      });

      it('deletes the preserved originalId on default regeneration', async () => {
        mockRequest.session.originalId = 'original-session-id';
        const session = new ExpressSession(mockRequest);
        await session.regenerate();
        expect(deleteSessionStorage).toHaveBeenCalledWith('original-session-id');
        expect(mockRequest.session.regenerate).toHaveBeenCalledOnce();
      });

      it('captures the storage ID before express-session synchronously replaces req.session on default regeneration', async () => {
        mockRequest.session.originalId = 'original-session-id';
        mockRequest.session.regenerate = vi.fn().mockImplementation((callback: (err: unknown) => void) => {
          mockRequest.session = mock<Request['session']>({ id: 'rotated-session-id' });
          callback(undefined);
        });
        vi.mocked(deleteSessionStorage).mockImplementationOnce(async () => {
          await Promise.resolve();
        });

        const session = new ExpressSession(mockRequest);
        await expect(session.regenerate()).resolves.toBeUndefined();

        expect(deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('original-session-id');
      });

      it('touches existing storage and records originalId across repeated preserveOriginalId regenerations', async () => {
        let nextId = 'rotated-session-1';
        const createExpressSession = (id: string): Request['session'] => ({
          cookie: mock<Request['session']['cookie']>(),
          destroy: vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(undefined)),
          id,
          regenerate: vi.fn().mockImplementation((callback: (err: unknown) => void) => {
            mockRequest.session = createExpressSession(nextId);
            callback(undefined);
          }),
          reload: vi.fn(),
          resetMaxAge: vi.fn(),
          save: vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(undefined)),
          touch: vi.fn(),
        });
        mockRequest.session = createExpressSession('mockSessionId');

        const session = new ExpressSession(mockRequest);
        await session.regenerate({ preserveOriginalId: true });

        expect(deleteSessionStorage).not.toHaveBeenCalled();
        expect(touchSessionStorage).toHaveBeenCalledExactlyOnceWith('mockSessionId');
        expect(session.id).toBe('rotated-session-1');
        expect(mockRequest.session.originalId).toBe('mockSessionId');
        expect(getSessionStorageId(session)).toBe('mockSessionId');

        nextId = 'rotated-session-2';
        await session.regenerate({ preserveOriginalId: true });

        expect(deleteSessionStorage).not.toHaveBeenCalled();
        expect(touchSessionStorage).toHaveBeenCalledTimes(2);
        expect(touchSessionStorage).toHaveBeenLastCalledWith('mockSessionId');
        expect(session.id).toBe('rotated-session-2');
        expect(mockRequest.session.originalId).toBe('mockSessionId');
        expect(getSessionStorageId(session)).toBe('mockSessionId');
      });

      it('does not rotate Express session or write originalId when touchSessionStorage rejects', async () => {
        const touchError = new Error('Redis touch failed');
        vi.mocked(touchSessionStorage).mockRejectedValueOnce(touchError);

        const session = new ExpressSession(mockRequest);

        await expect(session.regenerate({ preserveOriginalId: true })).rejects.toBe(touchError);
        expect(mockRequest.session.regenerate).not.toHaveBeenCalled();
        expect(mockRequest.session.originalId).toBeUndefined();
      });

      it('does not write originalId when Express session regeneration fails', async () => {
        const regenerateError = new Error('Express regenerate failed');
        mockRequest.session.regenerate = vi.fn().mockImplementation((callback: (err: unknown) => void) => callback(regenerateError));

        const session = new ExpressSession(mockRequest);

        await expect(session.regenerate({ preserveOriginalId: true })).rejects.toBe(regenerateError);
        expect(touchSessionStorage).toHaveBeenCalledExactlyOnceWith('mockSessionId');
        expect(mockRequest.session.originalId).toBeUndefined();
      });
    });

    describe('save', () => {
      it('should save the session', async () => {
        const session = new ExpressSession(mockRequest);
        await session.save();
        expect(mockRequest.session.save).toHaveBeenCalledOnce();
      });
    });

    describe('sanitizeKey', () => {
      it('should sanitize the key', () => {
        const session = new ExpressSession(mockRequest);
        const sanitizedKey = session['sanitizeKey'](' sanitized key!@#$%^');
        expect(sanitizedKey).toBe('_sanitized_key___$__');
      });

      it('should throw an error if key is empty', () => {
        const session = new ExpressSession(mockRequest);
        expect(() => session['sanitizeKey'](' ')).toThrowError('Session key cannot be empty');
      });

      it('should prepend an underscore if the key starts with a number', () => {
        const session = new ExpressSession(mockRequest);
        const sanitizedKey = session['sanitizeKey']('123key');
        expect(sanitizedKey).toBe('_123key');
      });
    });

    describe('assertNotReservedKey', () => {
      it('should not throw an error if the key is not reserved', () => {
        const session = new ExpressSession(mockRequest);
        expect(() => session['assertNotReservedKey']('test-key')).not.toThrowError();
      });

      it.each(ExpressSession.SESSION_RESERVED_KEYS)('should throw an error if the key [%s] is reserved', (key) => {
        const session = new ExpressSession(mockRequest);
        expect(() => session['assertNotReservedKey'](key)).toThrowError(`Session key '${key}' is reserved`);
      });
    });
  });

  describe('NoopSession', () => {
    let session: NoopSession;

    beforeEach(() => {
      session = new NoopSession();
    });

    it('should throw error on id access', () => {
      expect(() => session.id).toThrowError('No session available in stateless context');
    });

    it('should always return false for has', () => {
      expect(session.has('anyKey' as SessionKey)).toBe(false);
    });

    it('should always return undefined for find', () => {
      expect(Option.isNone(session.find('anyKey' as SessionKey))).toBe(true);
    });

    it('should throw error on get', () => {
      expect(() => session.get('anyKey' as SessionKey)).toThrowError('No session available in stateless context');
    });

    it('should throw error on set', () => {
      expect(() => session.set('anyKey' as SessionKey, 'anyValue')).toThrowError('No session available in stateless context');
    });

    it('should always return false for unset', () => {
      expect(session.unset('anyKey' as SessionKey)).toBe(false);
    });

    it('should throw error on initialize', () => {
      expect(() => session.initialize()).toThrowError('No session available in stateless context');
    });

    it('should not throw error on destroy', async () => {
      await expect(session.destroy()).resolves.toBeUndefined();
    });

    it('should not throw error on save', async () => {
      await expect(session.save()).resolves.toBeUndefined();
    });
  });
});
