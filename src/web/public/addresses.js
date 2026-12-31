// The parts of a postal address, in the order of a vCard ADR. The server and the browser both use this.

export const ADDRESS_PARTS = {
  poBox: 'PO box',
  extendedAddress: 'Extended address',
  street: 'Street',
  city: 'City',
  region: 'State or region',
  postalCode: 'Postal code',
  country: 'Country',
};

/** The parts as one line. */
export const formatAddress = (address) => Object.keys(ADDRESS_PARTS)
  .map((key) => String(address[key] ?? '').trim()).filter(Boolean).join(', ');
