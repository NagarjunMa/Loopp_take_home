create table if not exists public.customers (
  id text primary key,
  email text not null unique,
  name text not null,
  tier text not null check (tier in ('standard', 'gold', 'vip')),
  risk_flags text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  id text primary key,
  customer_id text not null references public.customers(id),
  status text not null check (status in ('processing', 'shipped', 'delivered', 'cancelled')),
  order_date date not null,
  delivered_at date,
  total_cents integer not null check (total_cents >= 0),
  payment_method text not null,
  refund_status text not null default 'none' check (refund_status in ('none', 'partial', 'refunded'))
);

create table if not exists public.order_items (
  id text primary key,
  order_id text not null references public.orders(id),
  sku text not null,
  name text not null,
  category text not null,
  quantity integer not null check (quantity > 0),
  unit_price_cents integer not null check (unit_price_cents >= 0),
  final_sale boolean not null default false,
  digital boolean not null default false,
  personalized boolean not null default false
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  scenario_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.refund_decisions (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  order_id text references public.orders(id),
  status text not null check (status in ('approved', 'denied', 'escalated', 'needs_info')),
  amount_cents integer not null default 0,
  rule_ids text[] not null default '{}',
  eligible_item_ids text[] not null default '{}',
  denied_item_ids text[] not null default '{}',
  explanation text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.trace_events (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  step_name text not null,
  event_type text not null check (event_type in ('graph', 'tool', 'policy', 'llm', 'verifier', 'error')),
  tool_name text,
  input_json jsonb,
  output_json jsonb,
  latency_ms integer not null default 0,
  token_input integer not null default 0,
  token_output integer not null default 0,
  estimated_cost_usd numeric(12, 6) not null default 0,
  retry_count integer not null default 0,
  error text,
  rule_ids text[] not null default '{}',
  created_at timestamptz not null default now()
);

alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.refund_decisions enable row level security;
alter table public.trace_events enable row level security;

create index if not exists idx_orders_customer_id on public.orders(customer_id);
create index if not exists idx_order_items_order_id on public.order_items(order_id);
create index if not exists idx_messages_conversation_id on public.messages(conversation_id);
create index if not exists idx_trace_events_conversation_id on public.trace_events(conversation_id);
