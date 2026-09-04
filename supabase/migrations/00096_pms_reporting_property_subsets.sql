-- 00096: property subsets from the PMS Reporting sheet
--
-- Migrations are applied by hand in the Supabase SQL editor (the Netlify build
-- does not run them). This one is a data change on tenants, not a schema change.
--
-- Source: the account-management team's "PMS Reporting" sheet
-- https://docs.google.com/spreadsheets/d/1QKJ25NKCJK07d8Bu1EvQD5ccqQWqPmbsze3U9vDlTBg
-- Its Properties column names, per client, the listings the AMs include when
-- they pull direct revenue by hand. Six clients share a PMS account with other
-- clients (five on one Guesty account, one on Hostaway), so without an explicit
-- subset their dashboards read other clients' bookings. tenants.pms_included_property_ids
-- is the mechanism every pms_bookings reader already honours through
-- resolvePropertyIds (src/lib/pms/property-filter.ts); it holds pms_properties.id
-- values, so each statement resolves the PMS listing ids (pms_properties.external_id)
-- to our ids at run time.
--
-- Matching was done against pms_properties.name and, for Stay Saluda, the Guesty
-- listing title (the sheet uses the older CabinFever nicknames; Guesty now names
-- them SGC and SMR). Live state on 3 Sep 2026 before this ran:
--   Treetop Escapes    filter "Treetop" matched no listing -> whole shared account (297)
--   Stay Saluda        filter "Saluda" matched 1 active listing (Saluda Summit only)
--   Ridge & Falls      no filter -> whole shared account (297)
--   Best Texas Travel  no filter -> all 57 Hostaway listings
--   Inspired Retreats  8 ids, all Mentone / Cragsmere listings that the sheet
--                      attributes to Ridge & Falls, none of its own 14
--   Paradise Pointe    29 ids: the sheet's 28 active listings plus The Grotto,
--                      missing the 4 listings Guesty has since deactivated
--
-- Each statement is wrapped in coalesce so that if none of the listed ids resolve
-- (a listing removed from Guesty, a typo), the tenant keeps its current value
-- instead of silently losing its filter.
--
-- Deliberate choices, flagged in the hand-off so the team can change them:
--   * Inactive listings named on the sheet are included (they hold past bookings).
--   * Stay Saluda's "NC Saluda Mtn. New#6" exists twice in Guesty (an inactive
--     listing and its active relisting "NC SMR (6) Twilight Timber"); both are in.
--   * Active listings NOT on the sheet are excluded, exactly as the AMs exclude
--     them: Paradise Pointe "The Grotto"; Stay Saluda "SGC (5) Good Times",
--     "SGC (5,6,7,8) Multiple Cabins", "SGC (8) Saluda Summit".
--   * Best Texas Travel's sheet codes RRTH1-6 and RRSC1-5 do not appear as
--     Hostaway names; they are read as Treehouse 1-6 and Waterfront Sky Cabin 1-5,
--     the only two numbered series with those counts. Confirm with the AM.

begin;

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '660b2de78b5b080013e94d1c', '660b2d8b3db5720011fb760d', '661404529668270082117d49',
      '661403e577fb810010d98109', '660b2e287b151100113155bf', '6614aa2da382d7001367c479',
      '660b31be63696c0011fff197', '660b30e15e82da0011033d35', '6614012deacf6e0011328068',
      '6613ed37966827008210d8a3', '66d1eacfbd0a4000137360f0', '6661c3eaf883a2000f67c333',
      '6613fa25640a6d001390f60c'
    )
), t.pms_included_property_ids)
where t.name = 'Treetop Escapes';
-- expect 13: GA TTE (01) .. (13) and (1-5) The Five Pines

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '6706aeaac8523a0092ad2b75', '6706aed1a13e3f007e471a8f', '6706ae4778090b0096a345f2',
      '6706aecb704e0000a4e69a7a', '6706adf9a13e3f007e471423', '6839c9d8d017050011d7ee30',
      '6839da534454720013c2b816', '6839d3d14454720013c26ca1', '6839ce2cd017050011d812e0',
      '6706aebd6967a500a1ab3923', '6706aed717080800992ac072', '6839d24eef532b0012261964',
      '6839cb69322f6400138a5064', '6839d2cc4ef9910010ee80db', '6706aeb117080800992abeb3',
      '6706aedda67f7a00a11a1b85', '67d46b4de3231c001134b46d', '6706ae8901ee730097236903',
      '6706ae23e0599700a126dd3c', '6706ae122d49160011d004bd', '6706ae2fe0599700a126de9b',
      '6706aeb89ab417009e46ab22', '6706ae7aaa9ab1008aec28f1', '67d48c16e3231c001135937f',
      '68d2d1649770f40010c76980', '6706aec4caacc600933cf800', '6706ae98956c5b009ee42554',
      '6706ae6012a5740098c1aacc', '6706ae3ff5205f009eb2988a', '6839ccbe47010100133ab6b8',
      '6839dad3f2e6230013f024bf', '6706ae52c8523a0092ad28d7'
    )
), t.pms_included_property_ids)
where t.name = 'Paradise Pointe';
-- expect 32: the sheet's AL (PP) and AL GSC listings (4 of them inactive)

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '660af60a6151a6001286668f', '690505ddec94ae000fe9e7f4', '690a108c7d7fac0012519310',
      '6887c0c05142400013362e19', '68434f74b9031b00123cfe2b', '6613edd34471890013dc134d',
      '6613f256cd98af0081ec30b2', '6787c6f79eca62000e3d5ee0', '660b2e4bf8bee30013b27d44',
      '660b2d57cc8c6b00115ccaf4', '6a58fbb31b65e300140e4522', '6a199c93d7f2b700152e90cc',
      '6a1996ba42dc3400128cd82b', '6a14916048f25b000fcb852d'
    )
), t.pms_included_property_ids)
where t.name = 'Inspired Retreats';
-- expect 14: MI Bluffview, MI Compass Down/Whole/Up, AL French Quarter, GA Retreat at
-- Wildwood, SC LakeshoreRetreat, SC Mtn View Escape, TN Mountainside Manor, TN The Pines,
-- GA The Lodge, GA (BCC) House of Blues, Alpine River Escape, Sterling Lodge

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '69d7fa20bcf18f0015aa1eeb', '681bb3e836d686000ee8ad70', '660b2abe63696c0011ffb945',
      '681ba4fe263bb3001bcd2a31', '660b2ada3efc07000f1af3bf', '660b2ae963696c0011ffbc90',
      '66145131dbecb300108519da', '6613f24d4471890013dc310f', '681bc16aa2717600116476ba',
      '68485e321a744d0016eae980'
    )
), t.pms_included_property_ids)
where t.name = 'Ridge & Falls';
-- expect 10: GA Menlo community, Dogwood, Menlo GA Tiny Home, Bluebell, Hickory Tiny Home,
-- Hemlock Hideaway, AL Mentone 17 Blk Dmnd, 3-Firefly, 12 Moonlight, 13-Dreamer

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '660af6ceb4989200122329ff', '660af65e6151a60012866e36', '69260bfc1f94ab0010e5c5c9',
      '6a67a9dc43ddde004cc73763', '68a8c884b8ccad002072445a', '6613fdb06022b3001131763e',
      '68a8b967782bd00013aa31da', '660af691d1d28300125f82dc', '661400fc04004a0012ac8bff',
      '6887a11247e07b000f50d650', '660af676d45fa7000ea5145e'
    )
), t.pms_included_property_ids)
where t.name = 'Stay Saluda';
-- expect 11: SGC (1) Ma & Pa's, (2) High Top, (3) Lover's Nest, (4) South Fork,
-- (6) Ever After Escape, (7) Bird's Nest; SMR (3) High Top Refuge, (4) Golden Dawn,
-- (5) Mountain Moonlight, (6) Twilight Timber plus its inactive predecessor

update tenants t
set pms_included_property_ids = coalesce((
  select array_agg(p.id::text order by p.name)
  from pms_properties p
  where p.tenant_id = t.id
    and p.external_id in (
      '442309', '442311', '442312', '442313', '442319', '442320',
      '442321', '442322', '442323', '442325', '442326'
    )
), t.pms_included_property_ids)
where t.name = 'Best Texas Travel';
-- expect 11: Treehouse 1-6 By Best Texas Travel, Waterfront Sky Cabin 1-5

commit;

-- Verify: counts should read 13, 32, 14, 10, 11, 11.
-- select t.name, coalesce(array_length(t.pms_included_property_ids, 1), 0) as included,
--        (select string_agg(p.name, ' | ' order by p.name) from pms_properties p
--          where p.id::text = any(t.pms_included_property_ids)) as names
-- from tenants t
-- where t.name in ('Treetop Escapes','Paradise Pointe','Inspired Retreats','Ridge & Falls','Stay Saluda','Best Texas Travel')
-- order by 1;

-- Rollback (values captured 3 Sep 2026 before this migration):
-- update tenants set pms_included_property_ids = null where name in ('Treetop Escapes','Ridge & Falls','Stay Saluda','Best Texas Travel');
-- update tenants set pms_included_property_ids = '{b1a0f5b2-4ab7-44aa-a1de-d6a440afd001,76ddb66b-eee8-46e2-aa77-50cbd845bb4b,ac1401c0-d1c7-4aca-a83c-467910a52f08,6db83011-4868-46cf-bddd-dae619eb3078,eb74cfcc-0c1b-48e0-8e8e-27d1c95cc1b8,af4490ab-1b94-4756-b779-5fc94e7be8d8,44b8d6e8-0de3-4886-bdd4-bdb4c827aa0a,998c5634-f1ab-4b5d-b651-b32482b63ca9}' where name = 'Inspired Retreats';
-- update tenants set pms_included_property_ids = '{f051340a-8036-4fe8-af86-c969b5b50f8e,d031ece2-eb12-4aa6-aa72-e5f193e31261,e4c91181-4eb2-4a71-a312-9bb6e9b48e92,b4a4b860-69cc-4d68-a0ae-995efb7184f8,3af5a186-c503-40d9-a2d1-08b18bafd53a,e9538759-88a8-44ae-a389-6bc1e53e8c00,43ac5ddb-3ea5-4783-8cd6-a1ee63acd371,73891517-9e3c-4ef5-a6fb-492c998070d5,6228b9bb-560c-496a-bfc5-b360832e4088,6307540f-c2e8-4803-a9d8-59ec5546e2cc,58e1835f-f058-444e-8cef-1c735b466f38,344a4cae-5741-4c74-a461-a6f49583bcfa,89cc4e09-305d-4f43-877d-2160dd923ff7,f1289d34-c34a-4a0d-8c70-7abc3a5ee273,691801ba-b662-4863-8eb3-8dc4020cac4c,1fc73e72-b125-4a8b-905b-40dd992c0e66,8f20b589-2706-4673-acac-95ca91159898,04cae65c-f4cf-4500-b5d8-e7723234c72c,6917a850-7006-4e86-b548-7c066d72fd07,3a8f16c3-8981-46bd-80ff-68c3aef50b2b,ed1276c8-0f8c-479a-8277-8bb09c7658b0,e4f9910b-3d73-43d4-af83-389f907e4d44,7475f6fb-2fd8-4fc8-b206-cde07f6a5f3d,a454fffa-b663-4159-88f8-f1c54e6f188c,e3ab3be8-bbfa-45c7-a192-809f9f1252b3,500949af-3efd-4277-82a1-65db9740fd2c,7281b210-a937-467f-b9e1-0e51beb3b8e9,ef6c3eee-684e-49bc-aa40-2a3a52e8aa4e,02a00bb6-866b-4db5-bf04-614de682a679}' where name = 'Paradise Pointe';
