import { redirectDocument } from 'react-router';

// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import * as z from 'zod';

import { getSessionStorages } from '~/.server/context/session-storages-context';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_REDIRECT_TARGET, ATTR_CDCP_SESSION_KEY } from '~/.server/logging/log-attributes';
import { StatusStorageKey } from '~/.server/routes/data/session-storage-keys';
import { getPathById } from '~/utils/route-utils';

export interface StatusState {
  readonly id: string;
  readonly statusCheckResult: {
    readonly statusId?: string;
  };
}

/**
 * Gets the status store for the current session.
 *
 * @returns The status store for the current session.
 */
function getSessionStore() {
  const sessionStorages = getSessionStorages();
  return sessionStorages.status;
}

/**
 * Schema for validating UUID.
 */
const idSchema = z.uuid();

type StatusStateParams = {
  lang: string;
};

export function getStatusStateIdFromUrl(url: string | URL) {
  const { searchParams } = new URL(url);
  return searchParams.get('id');
}

interface LoadStateArgs {
  id: string | null;
  params: StatusStateParams;
}

/**
 * Loads state.
 * @param args - The arguments.
 * @returns The loaded state.
 */
export async function loadStatusState({ id, params }: LoadStateArgs): Promise<StatusState> {
  const log = createLogger('status-route-helpers/loadStatusState');
  const statusIndexUrl = getPathById('public/status/index', params);
  const sessionStore = getSessionStore();

  const parsedId = idSchema.safeParse(id);

  if (!parsedId.success) {
    log.debug('Invalid status flow ID; redirecting to status index', { [ATTR_CDCP_REDIRECT_TARGET]: statusIndexUrl, [ATTR_SESSION_ID]: sessionStore.sessionId });
    throw redirectDocument(statusIndexUrl);
  }

  const stateOption = await sessionStore.find(new StatusStorageKey({ flowId: parsedId.data }));

  if (Option.isNone(stateOption)) {
    log.debug('Status session state not found; redirecting to status index', {
      [ATTR_CDCP_REDIRECT_TARGET]: statusIndexUrl,
      [ATTR_CDCP_SESSION_KEY]: parsedId.data,
      [ATTR_SESSION_ID]: sessionStore.sessionId,
    });
    throw redirectDocument(statusIndexUrl);
  }

  return stateOption.value;
}

interface SaveStateArgs {
  id: string;
  params: StatusStateParams;
  state: Partial<OmitStrict<StatusState, 'id'>>;
  remove?: keyof OmitStrict<StatusState, 'id'>;
}

/**
 * Saves status state.
 * @param args - The arguments.
 * @returns The new status state.
 */
export async function saveStatusState({ id, params, state }: SaveStateArgs) {
  const log = createLogger('status-route-helpers/saveStatusState');
  const currentState = await loadStatusState({ id, params });

  const newState = {
    ...currentState,
    ...state,
  } satisfies StatusState;

  const sessionStore = getSessionStore();
  await sessionStore.set(new StatusStorageKey({ flowId: currentState.id }), newState);
  log.debug('Status session state saved', { [ATTR_CDCP_SESSION_KEY]: currentState.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return newState;
}

interface ClearStateArgs {
  id: string;
  params: StatusStateParams;
}

/**
 * Clears status state.
 * @param args - The arguments.
 */
export async function clearStatusState({ id, params }: ClearStateArgs) {
  const log = createLogger('status-route-helpers/clearStatusState');
  const state = await loadStatusState({ id, params });
  const sessionStore = getSessionStore();
  await sessionStore.delete(new StatusStorageKey({ flowId: state.id }));
  log.debug('Status session state cleared', { [ATTR_CDCP_SESSION_KEY]: state.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
}

interface StartArgs {
  id: string;
}

/**
 * Starts status state.
 * @param args - The arguments.
 * @returns The initial status state.
 */
export async function startStatusState({ id }: StartArgs) {
  const log = createLogger('status-route-helpers/startStatusState');
  const parsedId = idSchema.parse(id);

  const initialState: StatusState = {
    id: parsedId,
    statusCheckResult: {},
  };

  const sessionStore = getSessionStore();
  await sessionStore.set(new StatusStorageKey({ flowId: parsedId }), initialState);
  log.debug('Status session state started', { [ATTR_CDCP_SESSION_KEY]: parsedId, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return initialState;
}

interface GetStatusResultUrlArgs {
  id: string;
  params: StatusStateParams;
}

export function getStatusResultUrl({ id, params }: GetStatusResultUrlArgs) {
  return getPathById('public/status/result', params) + `?id=${id}`;
}
