-- TakeoffPro — 0004: allow AutoCAD DXF sheets. Run AFTER 0001–0003 in Supabase Dashboard → SQL Editor.
alter table public.sheets drop constraint if exists sheets_source_type_check;
alter table public.sheets add constraint sheets_source_type_check
  check (source_type in ('pdf', 'png', 'jpg', 'camera', 'dxf'));
