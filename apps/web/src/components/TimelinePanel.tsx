import type { GraphSnapshot } from '@wgs/shared';
import { Activity, FileDiff, FolderOpenDot, X } from 'lucide-react';
import { useMemo, useState } from 'react';

interface TimelinePanelProps {
  changes: GraphSnapshot['changes'];
}

type TimelineChange = NonNullable<GraphSnapshot['changes']>[number];

type DiffSegment = {
  text: string;
  changed: boolean;
};

type DiffLine = {
  key: string;
  lineNumber: number | null;
  segments: DiffSegment[];
  changed: boolean;
};

function getTimestamp(change: TimelineChange): number | null {
  return typeof change.timestamp === 'number' ? change.timestamp : null;
}

function formatTime(value: unknown): string {
  if (!value) {
    return 'Unknown time';
  }

  const date = new Date(Number(value) || String(value));

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDateTime(value: unknown): string {
  if (!value) {
    return 'Unknown timestamp';
  }

  const date = new Date(Number(value) || String(value));

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRelativeTime(value: unknown): string {
  if (!value) {
    return 'just now';
  }

  const date = new Date(Number(value) || String(value));

  if (Number.isNaN(date.getTime())) {
    return 'just now';
  }

  const diffMs = Date.now() - date.getTime();
  const diffSeconds = Math.max(0, Math.round(diffMs / 1000));

  if (diffSeconds < 5) {
    return 'just now';
  }

  if (diffSeconds < 60) {
    return `${diffSeconds}s ago`;
  }

  const diffMinutes = Math.round(diffSeconds / 60);

  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }

  const diffHours = Math.round(diffMinutes / 60);

  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }

  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}

function getChangeKind(change: TimelineChange): string {
  return String(change.type ?? 'change');
}

function getChangePath(change: TimelineChange): string {
  return String(change.relativePath ?? change.path ?? 'Unknown path');
}

function getProjectLabel(change: TimelineChange): string | null {
  const value = change.projectId ?? null;
  return value ? String(value) : null;
}

function getChangeTone(change: TimelineChange): string {
  const kind = getChangeKind(change);

  switch (kind) {
    case 'add':
    case 'addDir':
      return 'timeline-item__badge timeline-item__badge--add';
    case 'unlink':
    case 'unlinkDir':
      return 'timeline-item__badge timeline-item__badge--remove';
    default:
      return 'timeline-item__badge timeline-item__badge--change';
  }
}

function getFileName(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? pathValue;
}

function getEditorLabel(kind: 'before' | 'after', change: TimelineChange): string {
  if (kind === 'before') {
    if (change.type === 'add') {
      return 'Previous content';
    }

    return 'Before change';
  }

  if (change.type === 'unlink') {
    return 'Current content';
  }

  return 'After change';
}

function getEditorContent(kind: 'before' | 'after', change: TimelineChange): string {
  const value = kind === 'before' ? change.previousContent : change.currentContent;
  return typeof value === 'string' ? value : '';
}

function getEditorPlaceholder(kind: 'before' | 'after', change: TimelineChange): string {
  if (kind === 'before' && change.type === 'add') {
    return 'This file did not exist before this change.';
  }

  if (kind === 'after' && change.type === 'unlink') {
    return 'This file was removed by this change.';
  }

  return 'No preview content available for this side of the change.';
}

function getEditorCharacterCount(kind: 'before' | 'after', change: TimelineChange): number {
  return getEditorContent(kind, change).length;
}

function canPreviewTextDiff(change: TimelineChange): boolean {
  if (!change.isTextContent) {
    return false;
  }

  return typeof change.previousContent === 'string' || typeof change.currentContent === 'string';
}

function splitContentLines(content: string): string[] {
  if (!content) {
    return [];
  }

  return content.replace(/\r\n/g, '\n').split('\n');
}

function getCommonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;

  while (index < limit && left[index] === right[index]) {
    index += 1;
  }

  return index;
}

function getCommonSuffixLength(left: string, right: string, prefixLength: number): number {
  const maxSuffix = Math.min(left.length, right.length) - prefixLength;
  let index = 0;

  while (
    index < maxSuffix &&
    left[left.length - 1 - index] === right[right.length - 1 - index]
  ) {
    index += 1;
  }

  return index;
}

function buildLineSegments(
  beforeLine: string | undefined,
  afterLine: string | undefined,
  kind: 'before' | 'after',
): DiffSegment[] {
  const current = kind === 'before' ? beforeLine ?? '' : afterLine ?? '';
  const other = kind === 'before' ? afterLine ?? '' : beforeLine ?? '';

  if (beforeLine === afterLine) {
    return current ? [{ text: current, changed: false }] : [];
  }

  if (beforeLine === undefined || afterLine === undefined) {
    return current ? [{ text: current, changed: true }] : [];
  }

  const prefixLength = getCommonPrefixLength(beforeLine, afterLine);
  const suffixLength = getCommonSuffixLength(beforeLine, afterLine, prefixLength);
  const changedEndIndex = Math.max(prefixLength, current.length - suffixLength);

  const leading = current.slice(0, prefixLength);
  const changed = current.slice(prefixLength, changedEndIndex);
  const trailing = suffixLength > 0 ? current.slice(current.length - suffixLength) : '';

  const segments: DiffSegment[] = [];

  if (leading) {
    segments.push({ text: leading, changed: false });
  }

  if (changed) {
    segments.push({ text: changed, changed: true });
  }

  if (trailing) {
    segments.push({ text: trailing, changed: false });
  }

  if (segments.length === 0 && current !== other) {
    segments.push({ text: current, changed: true });
  }

  return segments;
}

function buildDiffLines(change: TimelineChange, kind: 'before' | 'after'): DiffLine[] {
  const beforeLines = splitContentLines(getEditorContent('before', change));
  const afterLines = splitContentLines(getEditorContent('after', change));
  const totalLines = Math.max(beforeLines.length, afterLines.length);

  if (totalLines === 0) {
    return [];
  }

  const lines: DiffLine[] = [];
  let beforeNumber = 0;
  let afterNumber = 0;

  for (let index = 0; index < totalLines; index += 1) {
    const beforeLine = beforeLines[index];
    const afterLine = afterLines[index];

    if (beforeLine !== undefined) {
      beforeNumber += 1;
    }

    if (afterLine !== undefined) {
      afterNumber += 1;
    }

    lines.push({
      key: `${kind}-${index}`,
      lineNumber:
        kind === 'before'
          ? beforeLine !== undefined
            ? beforeNumber
            : null
          : afterLine !== undefined
            ? afterNumber
            : null,
      segments: buildLineSegments(beforeLine, afterLine, kind),
      changed: beforeLine !== afterLine,
    });
  }

  return lines;
}

function renderDiffSegments(segments: DiffSegment[]) {
  if (segments.length === 0) {
    return <span className="timeline-diff-pane__line-placeholder">&nbsp;</span>;
  }

  return segments.map((segment, index) =>
    segment.changed ? (
      <mark className="timeline-diff-pane__mark" key={`mark-${index}`}>
        {segment.text || ' '}
      </mark>
    ) : (
      <span key={`plain-${index}`}>{segment.text || '\u00A0'}</span>
    ),
  );
}

export default function TimelinePanel({ changes }: TimelinePanelProps) {
  const [selectedChange, setSelectedChange] = useState<TimelineChange | null>(null);

  const items = useMemo(() => {
    const source: TimelineChange[] = Array.isArray(changes) ? changes : [];

    return [...source]
      .sort((left, right) => Number(getTimestamp(right) ?? 0) - Number(getTimestamp(left) ?? 0))
      .slice(0, 80);
  }, [changes]);

  const handleClosePreview = () => {
    setSelectedChange(null);
  };

  return (
    <>
      <section className="panel-card panel-card--fill">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Activity</p>
            <h2 className="panel-title">Recent file changes</h2>
          </div>
          <div className="panel-meta">
            <Activity size={16} />
            <span>{items.length}</span>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="empty-state empty-state--compact">
            <strong>No recent changes</strong>
            <span className="muted">Live file activity will appear here when the watcher emits updates.</span>
          </div>
        ) : (
          <div className="timeline-list">
            {items.map((change, index) => {
              const timestamp = getTimestamp(change);
              const pathValue = getChangePath(change);
              const fileName = getFileName(pathValue);
              const projectLabel = getProjectLabel(change);
              const kind = getChangeKind(change);
              const canPreview = canPreviewTextDiff(change);

              return (
                <button
                  className={canPreview ? 'timeline-item timeline-item--interactive' : 'timeline-item'}
                  key={`${String(change.id ?? pathValue)}-${index}`}
                  onClick={() => {
                    if (canPreview) {
                      setSelectedChange(change);
                    }
                  }}
                  type="button"
                >
                  <div className="timeline-item__time">
                    <strong>{formatTime(timestamp)}</strong>
                    <span title={formatDateTime(timestamp)}>{formatRelativeTime(timestamp)}</span>
                  </div>

                  <div className="timeline-item__body">
                    <div className="timeline-item__topline">
                      <span className={getChangeTone(change)}>{kind}</span>
                      <strong>{fileName}</strong>
                    </div>

                    <span className="timeline-item__path" title={pathValue}>
                      <FileDiff size={13} />
                      <span>{pathValue}</span>
                    </span>

                    <div className="timeline-item__footer">
                      {projectLabel ? (
                        <span className="timeline-item__project">
                          <FolderOpenDot size={13} />
                          <span>{projectLabel}</span>
                        </span>
                      ) : (
                        <span />
                      )}

                      {canPreview ? (
                        <span className="timeline-item__action">Open compare</span>
                      ) : (
                        <span className="timeline-item__action timeline-item__action--muted">
                          No text preview
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {selectedChange ? (
        <div className="modal-backdrop" onClick={handleClosePreview} role="presentation">
          <section
            aria-labelledby="activity-diff-title"
            aria-modal="true"
            className="settings-modal settings-modal--diff"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div className="settings-modal__header">
              <div>
                <p className="eyebrow">Activity compare</p>
                <h2 className="panel-title" id="activity-diff-title">
                  {getFileName(getChangePath(selectedChange))}
                </h2>
                <p className="graph-subtitle">{getChangePath(selectedChange)}</p>
              </div>

              <button className="icon-button" onClick={handleClosePreview} type="button">
                <X size={16} />
              </button>
            </div>

            <div className="settings-modal__body settings-modal__body--diff">
              <div className="timeline-diff-meta">
                <span className={getChangeTone(selectedChange)}>{getChangeKind(selectedChange)}</span>
                <span className="status-pill">
                  <Activity size={14} />
                  <span>{formatDateTime(getTimestamp(selectedChange))}</span>
                </span>
                {selectedChange.projectId ? (
                  <span className="timeline-item__project">
                    <FolderOpenDot size={13} />
                    <span>{selectedChange.projectId}</span>
                  </span>
                ) : null}
                {selectedChange.contentTruncated ? (
                  <span className="timeline-diff-note">Preview truncated for large file</span>
                ) : null}
              </div>

              <div className="timeline-diff-grid">
                {(['before', 'after'] as const).map((kind) => {
                  const content = getEditorContent(kind, selectedChange);
                  const characterCount = getEditorCharacterCount(kind, selectedChange);
                  const lines = buildDiffLines(selectedChange, kind);

                  return (
                    <section className="timeline-diff-pane" key={kind}>
                      <div className="timeline-diff-pane__header">
                        <div>
                          <p className="timeline-diff-pane__eyebrow">{kind === 'before' ? 'Before' : 'After'}</p>
                          <h3 className="timeline-diff-pane__title">{getEditorLabel(kind, selectedChange)}</h3>
                        </div>

                        <span className="timeline-diff-pane__meta">
                          {characterCount > 0 ? `${characterCount.toLocaleString()} chars` : 'Empty'}
                        </span>
                      </div>

                      <div className="timeline-diff-pane__body">
                        {content ? (
                          <div className="timeline-diff-pane__code" role="textbox" aria-readonly="true">
                            {lines.map((line) => (
                              <div
                                className={`timeline-diff-pane__line${
                                  line.changed ? ' timeline-diff-pane__line--changed' : ''
                                }${line.lineNumber === null ? ' timeline-diff-pane__line--missing' : ''}`}
                                key={line.key}
                              >
                                <span className="timeline-diff-pane__line-number">
                                  {line.lineNumber ?? '·'}
                                </span>
                                <code className="timeline-diff-pane__line-code">
                                  {renderDiffSegments(line.segments)}
                                </code>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="timeline-diff-pane__empty">{getEditorPlaceholder(kind, selectedChange)}</div>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
