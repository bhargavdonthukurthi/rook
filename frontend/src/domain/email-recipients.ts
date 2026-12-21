/** Parse the optional copy fields before performing any send preparation. */
export function parseEmailCopies(cc: string, bcc: string): { cc: string[]; bcc: string[] } {
  function parse(value: string, label: string) {
    const addresses = value.split(/[,;]/).map((address) => address.trim()).filter(Boolean);
    if (addresses.some((address) => !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address))) {
      throw new Error(`Enter valid email addresses in ${label}, separated by commas.`);
    }
    return addresses;
  }
  const copies = { cc: parse(cc, "Cc"), bcc: parse(bcc, "Bcc") };
  if (copies.cc.length + copies.bcc.length > 49) {
    throw new Error("Use at most 50 recipients including To, Cc and Bcc.");
  }
  return copies;
}
