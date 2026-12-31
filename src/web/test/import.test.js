import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeFields, normalize } from '../lib/contacts.js';
import { toCsv, toVcard } from '../lib/export.js';
import { parseContacts, planImport } from '../lib/import/index.js';

const read = async (content) => (await parseContacts(Buffer.from(content))).contacts.map(({ related, ...c }) => c);

test('reads a Google Contacts export', async () => {
  const [contact] = await read([
    'First Name,Last Name,Birthday,Labels,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value,Organization Name',
    'Grace,Ho, --05-23,Friends ::: * myContacts ::: * starred,* Home,g@example.com ::: g2@example.com,Mobile,0400 000 001,Acme',
  ].join('\n'));
  assert.equal(contact.name, 'Grace Ho');
  assert.equal(contact.birthday, '--05-23');
  assert.deepEqual(contact.groups, ['Friends']);
  assert.equal(contact.favorite, true);
  assert.deepEqual(contact.emails.map((e) => [e.label, e.value]), [['home', 'g@example.com'], ['home', 'g2@example.com']]);
  assert.equal(contact.company, 'Acme');
});

test('reads an Outlook export in the ANSI code page with day-first dates', async () => {
  const content = 'First Name,Last Name,Mobile Phone,Business Phone,Home Street,Home City,Birthday,Categories\n'
    + 'Zoë,Fox,0400 000 002,02 9000 0000,1 High St,Sydney,3/4/1990,Work;Golf\n'
    + 'Al,Ray,,,,,25/12/1980,\n';
  const [zoe] = (await parseContacts(Buffer.from(content, 'latin1'))).contacts;
  assert.equal(zoe.name, 'Zoë Fox');
  assert.equal(zoe.birthday, '1990-04-03');
  assert.deepEqual(zoe.phones.map((p) => p.label), ['mobile', 'business']);
  assert.deepEqual(zoe.addresses, [{ label: 'home', value: '1 High St, Sydney', street: '1 High St', city: 'Sydney' }]);
  assert.deepEqual(zoe.groups, ['Work', 'Golf']);
});

test('finds the header below the notes of a LinkedIn export', async () => {
  const [contact] = await read('Notes:\n"Some emails are missing."\n\nFirst Name,Last Name,URL,Email Address,Company,Position\n'
    + 'Ian,Kay,https://linkedin.com/in/ian,,Acme,Chef\n');
  assert.equal(contact.name, 'Ian Kay');
  assert.equal(contact.jobTitle, 'Chef');
  assert.deepEqual(contact.links, ['https://linkedin.com/in/ian']);
});

test('reads vCards from phones', async () => {
  const [apple, android] = await read([
    'BEGIN:VCARD', 'VERSION:3.0', 'N:王;小明;;;', 'item1.TEL;type=pref:+61 400 000 003', 'item1.X-ABLabel:_$!<Mother>!$_',
    'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-09', 'NOTE:Line one\\nLine two\\, with a comma and a very long', '  tail',
    'END:VCARD',
    'BEGIN:VCARD', 'VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;=E6=9D=8E=', '=E9=9B=B7;;;',
    'TEL;CELL:0400000004', 'END:VCARD',
  ].join('\r\n'));
  assert.equal(apple.name, '王小明');
  assert.equal(apple.birthday, '--03-09');
  assert.deepEqual(apple.phones, [
    { label: 'mother', value: '+61 400 000 003', countryCode: '61', number: '400 000 003', preferred: true },
  ]);
  assert.equal(apple.notes, 'Line one\nLine two, with a comma and a very long tail');
  assert.equal(android.name, '李雷');
  assert.deepEqual(android.phones, [{ label: 'mobile', value: '0400000004' }]);
});

test('keeps every field of an Android and Samsung vCard', async () => {
  const [{ related, photo, ...contact }] = (await parseContacts(Buffer.from([
    'BEGIN:VCARD', 'VERSION:2.1', 'N:Lee;Ann;;Dr;Jr', 'FN:Ann Lee',
    'TEL;CELL:0400000001', 'TEL;HOME;FAX:0290000001', 'TEL;CELL;PREF:0400000002', 'EMAIL;X-INTERNET:ann@example.com',
    'ADR;HOME;PREF:;;1 High St;Sydney CBD;NSW;2000;AU', 'X-SAMSUNGADR;HOME:;CBD;1 High St;Sydney;NSW;2000;AU;1 High St Sydney',
    'X-AIM:live:ann', 'X-ANDROID-CUSTOM:vnd.android.cursor.item/nickname;Annie;1;;;;',
    'X-ANDROID-CUSTOM:vnd.android.cursor.item/relation;Bo Lee;14;;;;',
    'X-ANDROID-CUSTOM:vnd.android.cursor.item/relation;Cy;0;Mentor;;;',
    'PHOTO;ENCODING=BASE64;JPEG:/9j/', ' 4AAQ', '', 'END:VCARD',
  ].join('\r\n')))).contacts;
  assert.equal(contact.namePrefix, 'Dr');
  assert.equal(contact.nameSuffix, 'Jr');
  assert.equal(contact.nickname, 'Annie');
  assert.deepEqual(contact.phones, [
    { label: 'mobile', value: '0400000002', preferred: true },
    { label: 'mobile', value: '0400000001' },
    { label: 'home fax', value: '0290000001' },
  ]);
  assert.deepEqual(contact.emails, [{ label: '', value: 'ann@example.com' }]);
  assert.deepEqual(contact.addresses, [{
    label: 'home', value: '1 High St Sydney', extendedAddress: 'CBD', street: '1 High St', city: 'Sydney',
    region: 'NSW', postalCode: '2000', country: 'AU', preferred: true,
  }]);
  assert.deepEqual(contact.imAddresses, [{ label: 'aim', value: 'live:ann' }]);
  assert.deepEqual(related, [{ type: 'spouse', name: 'Bo Lee' }, { type: 'other', name: 'Cy', label: 'mentor' }]);
  assert.deepEqual([...photo], [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
});

test('an export can be imported again without losing anything', async () => {
  const original = normalize({
    name: 'Jo "JJ" Ng, Jr; 張偉',
    namePrefix: 'Dr',
    nameSuffix: 'PhD',
    nickname: 'JJ',
    relationship: 'Cousin',
    company: '=SUM(1)',
    birthday: '1991-07-08',
    notes: 'First line\nSecond; line, with \\ and a long tail '.repeat(3).trim(),
    emails: [{ label: 'work', value: 'jo@example.com', preferred: true }, { value: 'jj@example.com' }],
    phones: [{ label: 'mobile', value: '+61 400 000 005' }, { label: 'home fax', value: '02 9000 0001' }],
    addresses: [
      { label: 'home', value: '2 Low Rd, Perth' },
      { label: 'work', value: 'Level 3; 4 Top St, Perth', street: '4 Top St', city: 'Perth', postalCode: '6000' },
      { label: 'other', poBox: '7', country: 'AU', preferred: true },
    ],
    imAddresses: [{ label: 'aim', value: 'live:jo', preferred: true }, { label: '', value: 'jo_1' }],
    links: ['https://example.com/a?b=1,2'],
    groups: ['Family', 'Book club'],
    favorite: true,
    keepInTouchDays: 14,
  });
  const csv = toCsv([original]);
  assert.match(csv, /'=SUM\(1\)/);
  assert.deepEqual(await read(csv), [original]);
  assert.deepEqual(await read(toVcard([original])), [original]);
});

test('relationships are read from sheets, Google and Apple exports, and written back', async () => {
  const related = async (content) => (await parseContacts(Buffer.from(content))).contacts.map((c) => c.related);
  assert.deepEqual(await related('Name,Relationships\nAnn,Wife: Bea ::: son: Cy\n'),
    [[{ type: 'spouse', name: 'Bea' }, { type: 'child', name: 'Cy' }]]);
  assert.equal((await read('Name,Birthday\nAnn,07-02\n'))[0].birthday, '--07-02');
  assert.deepEqual(await related('Name,Relation 1 - Label,Relation 1 - Value\nAnn,* Mother,Dee\n'),
    [[{ type: 'parent', name: 'Dee' }]]);
  assert.deepEqual(await related('BEGIN:VCARD\nFN:Ann\nitem1.X-ABRELATEDNAMES:Eli\nitem1.X-ABLabel:_$!<Brother>!$_\nEND:VCARD\n'),
    [[{ type: 'sibling', name: 'Eli' }]]);

  const people = [
    { id: '1', ...normalize({ name: 'Ann' }), relations: [{ id: '2', type: 'manager' }] },
    { id: '2', ...normalize({ name: 'Bo' }) },
  ];
  const expected = [[{ type: 'manager', name: 'Bo' }], [{ type: 'report', name: 'Ann' }]];
  assert.deepEqual(await related(toCsv(people)), expected);
  assert.deepEqual(await related(toVcard(people)), expected);
});

test('merging keeps both nicknames and the preferred phone', () => {
  const merged = mergeFields(
    normalize({ name: 'Ann', nickname: 'Annie', phones: [{ value: '0400 000 001' }] }),
    normalize({ name: 'Ann', nickname: 'annie, An', phones: [{ value: '+61 400 000 001', preferred: true }] }),
  );
  assert.equal(merged.nickname, 'Annie, An');
  assert.deepEqual(merged.phones, [{ label: '', value: '0400 000 001', preferred: true }]);
});

test('family members who share a phone are not duplicates of each other', () => {
  const person = (name, phone, email) => normalize({ name, phones: [{ value: phone }], emails: email ? [{ value: email }] : [] });
  const existing = [{ id: '1', ...person('Kim Park', '02 9000 0002') }];
  const { creates, duplicates } = planImport(existing, [
    person('Lee Park', '02 9000 0002'),
    person('Kim Park', '0400 999 999'),
    person('kim  park', '(02) 9000 0002'),
    person('Lee Park', '02 9000 0002'),
  ], 'skip');
  assert.deepEqual(creates.map((c) => c.name), ['Lee Park', 'Kim Park']);
  assert.deepEqual(duplicates, [null, null, 'Kim Park', 'Lee Park']);
});
