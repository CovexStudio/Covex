# Covex interface and terminology

Use the existing dark surface, mint accent, angular mark and restrained line work. The homepage diagram shows the relationship between the locked output, script and next spend. It has no numerical activity claims. Keep creator-authored themes separate.

| Element | Implementation |
| --- | --- |
| App chrome | `frontend/src/styles/phaseOne.css` extends the existing theme. Key actions use a 44 px minimum target and a 12 px radius. Keep high contrast ink on mint and a visible focus outline. |
| Review | `components/SpendApproval.jsx` and `spendApproval.css` keep the source form mounted. Use a short title, account, recipients, amounts, fee, change, technical disclosures and explicit action. Respect reduced motion, safe areas and keyboard navigation. |
| Hosted wallet | `wallet/web/style.css` and `connect.js` own confirmation layout. Keep the actual approving identity visible. Require separate acknowledgment of unknown script effects. Preserve space for controls as details change. |
| Code and identifiers | Use monospace for exact amounts, hashes and source. Wrap long values or scroll the code pane. Preserve full text when copying. Show line numbers and keep source in place after errors. |

## Language

- Connect grants account access. Approve authorizes the displayed request. Sign creates a signature. Send submits a signed transaction. Keep these steps distinct.
- Show a wallet refusal as **Rejected**, user dismissal as **Cancelled**, deadline expiry as **Expired**. Only offer retry on a new explicit action.
- **Accepted** means a node acknowledged the matching transaction. **Unknown** requires a status check. Use **Confirmed** only with supporting chain evidence. An indexed transaction alone does not establish final settlement.
- Use KAS for readable amounts and integer sompi for arithmetic. One KAS is 100,000,000 sompi. Preserve up to eight fractional digits and show exact fees before approval. Label timestamps with their timezone. Keep the network explicit.
