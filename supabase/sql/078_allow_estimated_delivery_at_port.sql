begin;

comment on column public.shipment_tracks.estimated_delivery_time is '预计送仓时间，已到港或清关中且尚未到仓时可编辑，至少晚于预计到仓时间2天';

create or replace function public.validate_shipment_track_estimates()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  delivery_changed boolean;
begin
  if TG_OP = 'INSERT' then
    delivery_changed := NEW.estimated_delivery_time is not null;
  else
    delivery_changed := NEW.estimated_delivery_time is distinct from OLD.estimated_delivery_time;
  end if;

  if delivery_changed then
    if coalesce(trim(NEW.latest_track), '') not in ('已到港', '清关中')
      or NEW.warehouse_arrived_time is not null
      or NEW.sailing_time is null
      or NEW.estimated_duration_days is null then
      raise exception '仅已到港或清关中、尚未到仓且已有预计到仓时间的货件可编辑预计送仓时间';
    end if;
    if NEW.estimated_delivery_time is not null
      and (NEW.estimated_delivery_time - NEW.sailing_time)::bigint < NEW.estimated_duration_days::bigint + 2 then
      raise exception '预计送仓时间须至少晚于预计到仓时间2天';
    end if;
  end if;

  -- 开船日期或时效调整后，清空不再满足间隔要求的旧预计送仓时间。
  -- 不阻断物流轨迹同步，也不因轨迹变化删除仍有效的历史预计值。
  if TG_OP = 'UPDATE' and (
    NEW.sailing_time is distinct from OLD.sailing_time
    or NEW.estimated_duration_days is distinct from OLD.estimated_duration_days
  ) and NEW.estimated_delivery_time is not null then
    if NEW.sailing_time is null or NEW.estimated_duration_days is null
      or (NEW.estimated_delivery_time - NEW.sailing_time)::bigint < NEW.estimated_duration_days::bigint + 2 then
      NEW.estimated_delivery_time := null;
    end if;
  end if;

  return NEW;
end;
$$;

commit;
