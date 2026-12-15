export const RAFFLE_TICKET_KAS = 10;
export const RAFFLE_CAPACITY = 1000;

export function raffleTicketChoice(raw, filled = 0, capacity = RAFFLE_CAPACITY) {
  const kas = Number(String(raw ?? '').trim());
  const tickets = !Number.isFinite(kas) || kas < RAFFLE_TICKET_KAS ? 0 : Math.floor(kas / RAFFLE_TICKET_KAS);
  const inDraw = Number.isFinite(filled) ? filled : 0;
  const room = capacity - inDraw;
  const whole = Number.isFinite(kas)
    && kas > 0
    && kas % RAFFLE_TICKET_KAS === 0
    && tickets > 0
    && tickets <= room;
  return { kas, tickets, room, whole };
}
