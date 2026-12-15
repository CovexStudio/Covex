// Visitor render must not throw when a published page names a block this
// catalog no longer registers. The editor still sees the raw type.

export function safePuckData(data, config) {
  const known = new Set(Object.keys(config?.components || {}));
  known.delete('UnknownBlock');
  const rows = Array.isArray(data?.content) ? data.content : [];
  const content = rows.map((row, index) => {
    if (row && typeof row.type === 'string' && known.has(row.type)) return row;
    return {
      type: 'UnknownBlock',
      props: {
        id: row?.props?.id || `UnknownBlock-${index}`,
        name: String(row?.type || 'block'),
      },
    };
  });
  const root = data?.root && typeof data.root === 'object' ? data.root : { props: {} };
  return { ...data, content, root };
}
