import { PromptEditor, type PromptEditorProps } from '@strukt/ui-kit';
import { forwardRef } from 'react';
import { Markdown } from './Markdown';

const preview = (text: string) => <Markdown text={text} />;

/**
 * The editor for every prompt, brief and instructions field: the ui-kit's PromptEditor with
 * Preview drawn by the app's Markdown renderer, the same one chats use.
 */
export const PromptField = forwardRef<HTMLTextAreaElement, Omit<PromptEditorProps, 'renderPreview'>>(
  function PromptField(props, ref) {
    return <PromptEditor ref={ref} renderPreview={preview} {...props} />;
  },
);
