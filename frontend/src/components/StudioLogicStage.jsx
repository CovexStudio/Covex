/**
 * Full-width opcode board for Studio and for a published lock page.
 * Spend controls are buttons. Everything else is a label.
 */
export default function StudioLogicStage({ heading, lede, groups, foot }) {
  const rows = Array.isArray(groups) ? groups.filter((group) => group?.items?.length) : [];
  if (!rows.length && !heading) return null;
  return (
    <section className="cvx-logic-stage" data-logic-stage="1">
      {heading ? <h3 className="cvx-logic-heading">{heading}</h3> : null}
      {lede ? <p className="cvx-logic-lede">{lede}</p> : null}
      {rows.length ? (
        <div className="cvx-logic-groups">
          {rows.map((group) => (
            <article key={group.id} className="cvx-logic-group">
              <p className="cvx-logic-kicker">{group.label}</p>
              <div className="cvx-logic-ops">
                {group.items.map((item) => {
                  const body = (
                    <>
                      <span className="cvx-logic-op-name">{item.name}</span>
                      {item.detail ? <span className="cvx-logic-op-detail">{item.detail}</span> : null}
                    </>
                  );
                  if (item.mode === 'spend' || item.mode === 'place') {
                    return (
                      <button
                        key={item.key || item.name}
                        type="button"
                        data-opcode-chip={item.mode === 'spend' ? 'button' : undefined}
                        data-logic-op={item.mode}
                        data-opcode-action={item.action || undefined}
                        data-opcode-tool={item.toolId || undefined}
                        className={`cvx-logic-op${item.mode === 'spend' ? ' cvx-logic-op-go' : ''}`}
                        onClick={item.onClick}
                      >
                        {body}
                      </button>
                    );
                  }
                  return (
                    <span
                      key={item.key || item.name}
                      data-opcode-chip="label"
                      data-logic-op="quiet"
                      className="cvx-logic-op"
                    >
                      {body}
                    </span>
                  );
                })}
              </div>
            </article>
          ))}
        </div>
      ) : null}
      {foot ? <p className="cvx-logic-foot">{foot}</p> : null}
    </section>
  );
}
