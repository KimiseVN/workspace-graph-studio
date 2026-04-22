import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';

import clsx from 'clsx';
import { ChevronRight, FileCode2, Folder, FolderOpen, FolderTree, Search } from 'lucide-react';

export interface ProjectFolderTreeItem {
  id: string;
  label: string;
  relativePath: string;
  projectId: string;
  projectName: string;
  graphNodeId: string | null;
  children: ProjectFolderTreeItem[];
  isProjectRoot: boolean;
  typeLabel?: string;
  isActive?: boolean;
  nodeKind?: string;
  extension?: string;
  parentId?: string | null;
}

interface ProjectsPanelProps {
  projectRoots: ProjectFolderTreeItem[];
  totalProjects: number;
  selectedFolderId: string | null;
  activeItemId?: string | null;
  onSelectFolder: (item: ProjectFolderTreeItem) => void;
  onJumpToMatch?: (item: ProjectFolderTreeItem) => void;
  search: string;
  onSearchChange: (value: string) => void;
}

function findFirstSearchMatch(items: ProjectFolderTreeItem[]): ProjectFolderTreeItem | null {
  for (const item of items) {
    if (item.nodeKind === 'file') {
      return item;
    }

    const nested = findFirstSearchMatch(item.children);

    if (nested) {
      return nested;
    }

    return item;
  }

  return null;
}

function getRootFolderLabel(item: ProjectFolderTreeItem) {
  const normalized = item.relativePath.replace(/\\/g, '/').replace(/\/+$/g, '');
  const lastSegment = normalized.split('/').filter(Boolean).pop();

  return lastSegment || item.label || item.projectName;
}

export default function ProjectsPanel({
  projectRoots,
  totalProjects,
  selectedFolderId,
  activeItemId,
  onSelectFolder,
  onJumpToMatch,
  search,
  onSearchChange,
}: ProjectsPanelProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const isSearching = search.trim().length > 0;
  const firstSearchMatch = isSearching ? findFirstSearchMatch(projectRoots) : null;

  const itemLookup = useMemo(() => {
    const byId = new Map<string, ProjectFolderTreeItem>();

    function visit(items: ProjectFolderTreeItem[]) {
      for (const item of items) {
        byId.set(item.id, item);
        visit(item.children);
      }
    }

    visit(projectRoots);
    return byId;
  }, [projectRoots]);

  const buildExpandedBranch = (
    item: ProjectFolderTreeItem | null,
    seed: Record<string, boolean> = {},
    includeSelf = false,
  ) => {
    const nextExpanded: Record<string, boolean> = { ...seed };
    let current: ProjectFolderTreeItem | null = item;
    let isOrigin = true;

    while (current) {
      if (current.children.length > 0 && (!isOrigin || includeSelf)) {
        nextExpanded[current.id] = true;
      }

      current = current.parentId ? itemLookup.get(current.parentId) ?? null : null;
      isOrigin = false;
    }

    return nextExpanded;
  };

  useEffect(() => {
    if (isSearching) {
      return;
    }

    if (!selectedFolderId) {
      setExpandedIds({});
      return;
    }

    const selectedItem = itemLookup.get(selectedFolderId) ?? null;
    setExpandedIds((current) => {
      return buildExpandedBranch(
        selectedItem,
        current,
        Boolean(selectedItem && selectedItem.children.length > 0),
      );
    });
  }, [isSearching, itemLookup, selectedFolderId]);

  function handleFolderToggle(item: ProjectFolderTreeItem) {
    setExpandedIds((current) => {
      const nextExpanded = { ...current };

      if (nextExpanded[item.id]) {
        delete nextExpanded[item.id];
        return nextExpanded;
      }

      return buildExpandedBranch(item, nextExpanded, true);
    });
  }

  function handleSelect(item: ProjectFolderTreeItem) {
    if (!isSearching) {
      setExpandedIds((current) => {
        return buildExpandedBranch(item, current, item.children.length > 0);
      });
    }

    onSelectFolder(item);
  }

  function renderItem(item: ProjectFolderTreeItem, depth = 0): ReactNode {
    const hasChildren = item.children.length > 0;
    const isExpanded = isSearching ? true : (expandedIds[item.id] ?? false);
    const isSelected = activeItemId ? activeItemId === item.id : selectedFolderId === item.id;
    const isFocusedScope = selectedFolderId === item.id;
    const rowStyle = { '--tree-depth': depth } as CSSProperties;
    const displayLabel = item.isProjectRoot ? getRootFolderLabel(item) : item.label;

    return (
      <div className="tree-node" key={item.id}>
        <div
          className={clsx('tree-row', {
            'tree-row--active': isSelected,
            'tree-row--focused': isFocusedScope && !isSelected,
            'tree-row--root': item.isProjectRoot,
            'tree-row--file': item.nodeKind === 'file',
          })}
          onClick={() => handleSelect(item)}
          style={rowStyle}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              handleSelect(item);
            }

            if (hasChildren && event.key === 'ArrowRight' && !isExpanded) {
              event.preventDefault();
              handleFolderToggle(item);
            }

            if (hasChildren && event.key === 'ArrowLeft' && isExpanded) {
              event.preventDefault();
              handleFolderToggle(item);
            }
          }}
        >
          <button
            className="tree-row__toggle"
            disabled={!hasChildren}
            onClick={(event) => {
              event.stopPropagation();

              if (hasChildren) {
                handleFolderToggle(item);
              }
            }}
            type="button"
            aria-label={isExpanded ? `Collapse ${displayLabel}` : `Expand ${displayLabel}`}
          >
            <ChevronRight
              className={clsx('tree-row__chevron', { 'tree-row__chevron--open': isExpanded })}
              size={14}
            />
          </button>

          <div className="tree-row__content">
            <span className="tree-row__title">
              {item.nodeKind === 'file' ? (
                <FileCode2 size={14} />
              ) : isExpanded ? (
                <FolderOpen size={14} />
              ) : (
                <Folder size={14} />
              )}
              <strong>{displayLabel}</strong>
            </span>
            <span className="tree-row__path">
              {item.isProjectRoot ? item.relativePath : item.relativePath.split('/').pop() || item.relativePath}
            </span>
          </div>

          <div className="tree-row__meta">
            {item.isProjectRoot ? <span className="tag-chip">{item.typeLabel ?? 'project'}</span> : null}
            <span className={clsx('tiny-dot', { 'tiny-dot--hot': item.isActive })} />
          </div>
        </div>

        {hasChildren && isExpanded ? (
          <div className="tree-row__children">{item.children.map((child) => renderItem(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  }

  return (
    <section className="panel-card panel-card--tree">
      <div className="panel-header">
        <div>
          <p className="eyebrow">Projects</p>
          <h2 className="panel-title">Root folders</h2>
        </div>
        <div className="panel-meta">
          <FolderTree size={16} />
          <span>{totalProjects}</span>
        </div>
      </div>

      <label className="search-field">
        <Search size={16} />
        <input
          className="search-input"
          placeholder="Search folders and files..."
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && firstSearchMatch) {
              event.preventDefault();
              onJumpToMatch?.(firstSearchMatch);
            }
          }}
        />
      </label>

      <div className="helper-row">
        <span className="muted">
          {projectRoots.length} visible / {totalProjects} total
        </span>
        {isSearching && firstSearchMatch ? (
          <span className="muted">Press Enter to jump</span>
        ) : selectedFolderId ? (
          <span className="muted">1 focused</span>
        ) : (
          <span className="muted">All collapsed by default</span>
        )}
      </div>

      <div className="project-list">
        {projectRoots.length === 0 ? (
          <div className="empty-state empty-state--compact">
            <strong>No matching folders</strong>
            <span className="muted">Try a different project, folder, or file name.</span>
          </div>
        ) : (
          <div className="tree-list">{projectRoots.map((item) => renderItem(item))}</div>
        )}
      </div>
    </section>
  );
}
