import { ISCMService } from '@codingame/monaco-vscode-api/vscode/vs/workbench/contrib/scm/common/scm.service';
import { SyncDescriptor } from '@codingame/monaco-vscode-api/vscode/vs/platform/instantiation/common/descriptors';
import getScmServiceOverride from '@codingame/monaco-vscode-scm-service-override';
import { SCMService } from '@codingame/monaco-vscode-scm-service-override/vscode/vs/workbench/contrib/scm/common/scmService';
import { aiScmId, repositoryName, type ScmSpace } from './scmSpace';

export { AI_SCM_ID, aiScmId } from './scmSpace';

type Provider = Parameters<SCMService['registerSCMProvider']>[0];

let space: ScmSpace | undefined;

/** Tells source control which space this frame shows, before the workbench starts. */
export function setScmSpace(next: ScmSpace): void {
  space = next;
}

class StruktScmService extends SCMService {
  override registerSCMProvider(provider: Provider) {
    const id = aiScmId(provider);
    if (id !== provider.id) Object.defineProperty(provider, 'id', { value: id, configurable: true });
    const name = repositoryName(provider, space);
    if (name) Object.defineProperty(provider, 'name', { value: name, configurable: true });
    return super.registerSCMProvider(provider);
  }
}

/** The workbench's source control services, with the id and name fixes above. */
export function scmServices() {
  return {
    ...getScmServiceOverride(),
    [ISCMService.toString()]: new SyncDescriptor(StruktScmService, [], true),
  };
}
