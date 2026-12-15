begin;

create or replace function public.require_instruction_arrival()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  arrived boolean;
begin
  if new.instruction_submitted is distinct from '是' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.instruction_submitted = '是' then
    return new;
  end if;

  if tg_table_name = 'shipment_records' then
    arrived := coalesce(new.overseas_warehouse_arrived_at <= now(), new.warehouse_arrived_status = '是');
  else
    select coalesce(s.overseas_warehouse_arrived_at <= now(), s.warehouse_arrived_status = '是')
      into arrived
      from public.shipment_records s
      where s.status = '有效' and btrim(s.shipment_no) = nullif(btrim(new.original_shipment_no), '');
  end if;

  if arrived is not true then
    raise exception '货件尚未到仓，不能提交送仓指令';
  end if;
  return new;
end;
$$;

drop trigger if exists require_instruction_arrival on public.shipment_records;
create trigger require_instruction_arrival
before insert or update of instruction_submitted on public.shipment_records
for each row execute function public.require_instruction_arrival();

drop trigger if exists require_instruction_arrival on public.relabel_records;
create trigger require_instruction_arrival
before insert or update of instruction_submitted on public.relabel_records
for each row execute function public.require_instruction_arrival();

commit;
