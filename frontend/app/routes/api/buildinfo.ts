import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';

import type { Route } from './+types/buildinfo';

/**
 * An API endpoint that returns the build info.
 */
export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const buildInfo = await appContainer.get(TYPES.BuildInfoService).getBuildInfo();
  const imageTag = `${buildInfo.buildVersion}-${buildInfo.buildRevision}-${buildInfo.buildId}`;

  return Response.json({ ...buildInfo, imageTag });
}
