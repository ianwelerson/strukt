/**
 * Where a server or API source added from a project goes: the repo's `.strukt/mcp.json`, for
 * that project only, or Strukt's own list on this Mac, for every project. The info mark says
 * the difference.
 */
import { InfoTip, Label, Segmented } from '@strukt/ui-kit';
import f from './mcp.module.css';

export type Where = 'project' | 'app';

/** What the info mark says: the difference between the two. */
export const whereHelp = (projectName?: string) =>
  `This project only saves it in ${projectName ? `${projectName}’s` : 'the repo’s'} .strukt/mcp.json, so only this project uses it and others who open the repo can add it too. Globally keeps it in Strukt on this Mac, for every project.`;

export function WhereField({
  value,
  onChange,
  projectName,
}: {
  value: Where;
  onChange: (where: Where) => void;
  projectName?: string | undefined;
}) {
  return (
    <div className={f.field}>
      <span className={f.fieldHead}>
        <Label>Where</Label>
        <InfoTip label="About Where" content={whereHelp(projectName)} />
      </span>
      <Segmented
        label="Where"
        value={value}
        onChange={onChange}
        options={[
          { value: 'project', label: 'This project only' },
          { value: 'app', label: 'Globally' },
        ]}
      />
    </div>
  );
}
