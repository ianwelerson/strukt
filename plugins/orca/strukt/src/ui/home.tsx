// Strukt's Home in an Orca bot: the command that gives a bot Strukt's tools. The bot reads Strukt
// at once; anything it asks Strukt to do waits as a card in Needs you for your yes.
import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { Button, Panel } from '@strukt/ui-kit';
import { orca } from '@strukt/orca-shared/orca';

export function HomeSetup() {
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    void orca.plugin
      .request('home.command')
      .then((r) => setCommand(r.command))
      .catch(() => setCommand(null));
  }, []);
  if (!command) return null;
  return (
    <Panel
      title="Strukt in a bot"
      right={
        <Button
          size="sm"
          icon={<Copy size={13} />}
          onClick={() =>
            void navigator.clipboard.writeText(command).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          {copied ? 'Copied' : 'Copy the command'}
        </Button>
      }
      foot={
        <span className="sk-note">
          Run it once in a terminal. The bot can then read Strukt and ask it to queue, start or pause work.
          Each ask waits in Needs you for your yes.
        </span>
      }
    >
      <code className="sk-command">{command}</code>
    </Panel>
  );
}
