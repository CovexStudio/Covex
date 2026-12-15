import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUTTON_OPCODE_NAMES } from '../studioOpcodeKit.js';
import { catalogBoardItems, logicFamily, opcodeBoardItems } from '../studioLogic.js';
import StudioLogicStage from '../../components/StudioLogicStage.jsx';

describe('Studio logic board', () => {
  it('gives every placeable opcode a family other than the leftover band', () => {
    const leftover = BUTTON_OPCODE_NAMES.filter((name) => logicFamily(name).id === 'script');
    expect(leftover).toEqual([]);
    expect(BUTTON_OPCODE_NAMES.length).toBeGreaterThan(200);
  });

  it('fills the page with one band per family and keeps a spend as a button', () => {
    const groups = catalogBoardItems(['OpCheckSig', 'OpAdd', 'OpIf'], () => {});
    expect(groups.map((group) => group.id)).toEqual(['sign', 'flow', 'math']);
    const html = renderToStaticMarkup(
      <StudioLogicStage
        heading="Opcodes"
        groups={opcodeBoardItems(
          [
            { name: 'OpCheckSig', push: false, wiresButton: true },
            { name: 'OpDup', push: false, wiresButton: true },
            { name: 'Push(32)', push: true },
          ],
          [{ id: 'spend', action: 'spend', opcodes: ['OpCheckSig'] }],
          (intent) => () => intent,
        )}
      />,
    );
    expect(html).toContain('data-logic-stage="1"');
    expect(html).toContain('data-opcode-chip="button"');
    expect(html).toContain('>OpCheckSig<');
    expect(html).toContain('data-opcode-chip="label"');
    expect(html).toContain('>OpDup<');
    expect(html).not.toContain('Push(32)');
    expect(html).toContain('cvx-logic-ops');
  });
});
