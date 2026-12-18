// Both public contact fields are optional. These predicates validate a supplied, nonempty value.
export function validContactPhone(value) {
  const digits = value.replace(/[^0-9]/g, "");
  return value.length <= 40 && /^\+?[0-9 ()-]+$/.test(value) && digits.length >= 7 && digits.length <= 15;
}

export function validContactEmail(value) {
  const [local, domain, extra] = value.split("@");
  const atom = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
  const label = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;
  return value.length <= 254 && local.length <= 64 && extra === undefined && Boolean(domain?.includes("."))
    && local.split(".").every(part => atom.test(part)) && domain.split(".").every(part => label.test(part))
    && !/%0[ad]/i.test(value);
}

export function contactValueKey(field, value) {
  return field === "phone" ? value.replace(/[^+0-9]/g, "") : value.toLowerCase();
}
