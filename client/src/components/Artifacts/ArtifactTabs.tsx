import { Suspense, useRef } from 'react';
import remarkGfm from 'remark-gfm';
import ReactMarkdown from 'react-markdown';
import { Spinner } from '@librechat/client';
import * as Tabs from '@radix-ui/react-tabs';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react/unstyled';
import type { editor } from 'monaco-editor';
import type { ProcessedMermaidSvg } from '~/utils/diagram/export';
import { isMarkdownArtifactType, normalizeArtifactType } from '~/utils/artifacts';
import { MermaidRenderer } from '~/components/Messages/Content/Mermaid/Mermaid';
import { MERMAID_ARTIFACT_TYPE, type Artifact } from '~/common/artifacts';
import { useArtifactCode } from '~/Providers/EditorContext';
import { ArtifactCodeEditor } from './ArtifactCodeEditor';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import { useLocalize } from '~/hooks';

const SandboxArtifactTabs = lazyWithRecovery(() => import('./SandboxArtifactTabs'));

interface ArtifactTabsProps {
  artifact: Artifact;
  previewRef: React.MutableRefObject<SandpackPreviewRef>;
  isSharedConvo?: boolean;
  onMermaidExportReady?: (data: ProcessedMermaidSvg | null) => void;
}

function LoadingArtifactTabs() {
  const localize = useLocalize();

  return (
    <div
      className="bg-surface-primary text-text-secondary flex h-full w-full items-center justify-center"
      role="status"
    >
      <Spinner className="size-5" aria-hidden="true" />
      <span className="sr-only">{localize('com_ui_loading')}</span>
    </div>
  );
}

function MermaidArtifactTabs({
  artifact,
  isSharedConvo,
  onMermaidExportReady,
}: Omit<ArtifactTabsProps, 'previewRef'>) {
  const localize = useLocalize();
  const editedCode = useArtifactCode(artifact.id);
  const monacoRef = useRef<editor.IStandaloneCodeEditor | null>(null);

  /* The buffer belongs to whichever artifact last wrote it: a freshly keyed
   * renderer must not show (or export) the diagram we navigated away from,
   * while a pane that remounted for another host keeps its unsaved text and a
   * displaced copy is just as much this artifact's own. */
  const content = editedCode ?? artifact.content ?? '';
  const isReadOnly = isSharedConvo === true || artifact.index == null;

  return (
    <div className="flex h-full w-full flex-col">
      <Tabs.Content
        value="code"
        id="artifacts-code"
        className="h-full w-full grow overflow-auto"
        tabIndex={-1}
      >
        <ArtifactCodeEditor artifact={artifact} monacoRef={monacoRef} readOnly={isReadOnly} />
      </Tabs.Content>

      <Tabs.Content
        value="preview"
        className="min-h-0 w-full flex-1 overflow-hidden p-4"
        tabIndex={-1}
      >
        {/* Keyed by artifact so switching between two diagrams cannot carry the
            previous render, its dimensions, or its export payload across the
            boundary while the new source debounces. */}
        <MermaidRenderer
          key={artifact.id}
          exportFilename={artifact.title ?? localize('com_ui_mermaid_diagram')}
          fillContainer
          onExportReady={onMermaidExportReady}
          showExpandButton={false}
          showHeader={false}
        >
          {content}
        </MermaidRenderer>
      </Tabs.Content>
    </div>
  );
}

function MarkdownArtifactTabs({
  artifact,
  isSharedConvo,
}: Pick<ArtifactTabsProps, 'artifact' | 'isSharedConvo'>) {
  const editedCode = useArtifactCode(artifact.id);
  const monacoRef = useRef<editor.IStandaloneCodeEditor | null>(null);

  return (
    <div className="flex h-full w-full flex-col">
      <Tabs.Content
        value="code"
        id="artifacts-code"
        className="h-full w-full grow overflow-auto"
        tabIndex={-1}
      >
        <ArtifactCodeEditor
          artifact={artifact}
          monacoRef={monacoRef}
          readOnly={isSharedConvo === true || artifact.index == null}
        />
      </Tabs.Content>
      <Tabs.Content
        value="preview"
        className="min-h-0 w-full flex-1 overflow-auto p-4 break-words"
        tabIndex={-1}
      >
        <div className="markdown prose text-text-primary max-w-none">
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={markdownComponents}>
            {editedCode ?? artifact.content ?? ''}
          </ReactMarkdown>
        </div>
      </Tabs.Content>
    </div>
  );
}

const markdownComponents = {
  a: ({
    node: _node,
    children,
    ...props
  }: React.ComponentPropsWithoutRef<'a'> & { node?: unknown }) => (
    <a {...props} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: ({
    node: _node,
    src,
    ...props
  }: React.ComponentPropsWithoutRef<'img'> & { node?: unknown }) => (
    <img
      {...props}
      src={src && /^https?:\/\//i.test(src) ? src : undefined}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  ),
};

export default function ArtifactTabs(props: ArtifactTabsProps) {
  if (isMarkdownArtifactType(props.artifact.type)) {
    return <MarkdownArtifactTabs artifact={props.artifact} isSharedConvo={props.isSharedConvo} />;
  }

  if (normalizeArtifactType(props.artifact.type ?? '') === MERMAID_ARTIFACT_TYPE) {
    return (
      <MermaidArtifactTabs
        artifact={props.artifact}
        isSharedConvo={props.isSharedConvo}
        onMermaidExportReady={props.onMermaidExportReady}
      />
    );
  }

  return (
    <Suspense fallback={<LoadingArtifactTabs />}>
      <SandboxArtifactTabs {...props} />
    </Suspense>
  );
}
