// Display only. Signing reviews, links and clipboard actions use the exact address.
export function addressHint(address) {
  const head = address.indexOf(':') + 6;
  return address.length > Math.max(22, head + 8)
    ? address.slice(0, head) + '\u2002' + address.slice(-8)
    : address;
}
