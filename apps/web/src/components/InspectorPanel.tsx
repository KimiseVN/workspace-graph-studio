import type { GraphEdge, GraphNode, GraphSnapshot, WorkspaceProject } from '@wgs/shared';
import { Link2, Radar, Sparkles } from 'lucide-react';

interface InspectorPanelProps {
  snapshot: GraphSnapshot | null;
  selectedNodeId: string | null;
}

type InspectorNode = GraphNode;
type InspectorProject = WorkspaceProject;
type EdgeEndpoint = string | number | { id?: string | number } | null | undefined;
type InspectorEdge = Omit<GraphEdge, 'source' | 'target'> & {
  source: EdgeEndpoint;
  target: EdgeEndpoint;
};

function getEdgeEndpointId(endpoint: EdgeEndpoint): string {
  if (endpoint && typeof endpoint === 'object') {
    return String(endpoint.id ?? '');
  }

  return String(endpoint ?? '');
}

function formatValue(value: unknown): string {
  if (value == null) {
    return '—';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return String(value);
}

export default function InspectorPanel({ snapshot, selectedNodeId }: InspectorPanelProps) {
  const nodes: InspectorNode[] = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
  const edges: InspectorEdge[] = Array.isArray(snapshot?.edges) ? (snapshot.edges as InspectorEdge[]) : [];
  const projects: InspectorProject[] = Array.isArray(snapshot?.projects) ? snapshot.projects : [];
  const selectedNode = nodes.find((node) => String(node.id) === selectedNodeId);

  if (!selectedNode) {
    return (
      <section className="panel-card panel-card--fill">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Inspector</p>
            <h2 className="panel-title">Node details</h2>
          </div>
          <Radar size={16} />
        </div>

        <div className="empty-state">
          <strong>Select a node in the graph</strong>
          <span className="muted">File, directory, and project metadata will appear here.</span>
        </div>
      </section>
    );
  }

  const relatedEdges = edges.filter((edge) => {
    const sourceId = getEdgeEndpointId(edge.source);
    const targetId = getEdgeEndpointId(edge.target);

    return sourceId === selectedNodeId || targetId === selectedNodeId;
  });

  const relatedNodes = relatedEdges
    .map((edge) => {
      const sourceId = getEdgeEndpointId(edge.source);
      const targetId = getEdgeEndpointId(edge.target);

      return sourceId === selectedNodeId ? targetId : sourceId;
    })
    .filter(Boolean);

  const relationCounts = relatedEdges.reduce<Record<string, number>>((accumulator, edge) => {
    const key = String(edge?.kind ?? 'related');
    accumulator[key] = (accumulator[key] ?? 0) + 1;
    return accumulator;
  }, {});

  const project = projects.find(
    (item) => String(item.id) === String(selectedNode.projectId ?? selectedNode.metadata?.projectId ?? ''),
  );

  const metadata = Object.entries((selectedNode.metadata as Record<string, unknown> | undefined) ?? {});

  return (
    <section className="panel-card panel-card--fill">
      <div className="panel-header">
        <div>
          <p className="eyebrow">Inspector</p>
          <h2 className="panel-title">{selectedNode.label ?? selectedNode.id}</h2>
        </div>
        <Sparkles size={16} />
      </div>

      <ul className="inspector-list">
        <li>
          <span>Kind</span>
          <strong>{formatValue(selectedNode.kind)}</strong>
        </li>
        <li>
          <span>Project</span>
          <strong>{formatValue(project?.name ?? selectedNode.projectId ?? selectedNode.metadata?.projectId)}</strong>
        </li>
        <li>
          <span>Path</span>
          <strong>{formatValue(selectedNode.path ?? selectedNode.relativePath)}</strong>
        </li>
        <li>
          <span>Activity</span>
          <strong>{selectedNode.isHot ? 'Hot' : 'Normal'}</strong>
        </li>
        <li>
          <span>Connections</span>
          <strong>{relatedEdges.length}</strong>
        </li>
      </ul>

      {Object.keys(relationCounts).length > 0 ? (
        <div className="subsection">
          <div className="subsection-title">
            <Link2 size={14} />
            <span>Edge summary</span>
          </div>
          <ul className="inspector-list inspector-list--dense">
            {Object.entries(relationCounts).map(([kind, count]) => (
              <li key={kind}>
                <span>{kind}</span>
                <strong>{count}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {relatedNodes.length > 0 ? (
        <div className="subsection">
          <div className="subsection-title">
            <Radar size={14} />
            <span>Linked nodes</span>
          </div>
          <ul className="plain-list">
            {relatedNodes.slice(0, 8).map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {metadata.length > 0 ? (
        <div className="subsection">
          <div className="subsection-title">
            <Sparkles size={14} />
            <span>Metadata</span>
          </div>
          <ul className="inspector-list inspector-list--dense">
            {metadata.slice(0, 10).map(([key, value]) => (
              <li key={key}>
                <span>{key}</span>
                <strong>{formatValue(value)}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
