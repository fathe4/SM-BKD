// Rebuilds init/10-core.sql from src/types/supabase.ts (no schema dump is in the repo).
// Defaults, ON DELETE rules and uniqueness are inferred. Replace with a real dump if you get one.
const fs = require("fs"), path = require("path");
const ts = fs.readFileSync(path.join(__dirname, "../src/types/supabase.ts"), "utf8");
const body = ts.slice(ts.indexOf("    Tables: {"), ts.indexOf("    Views: {"));
const TEXT_DEFAULTS = {
  "users.role": "user", "chat_participants.role": "member", "group_members.role": "member",
  "page_followers.role": "follower", "posts.visibility": "public", "stories.visibility": "public",
  "groups.visibility": "public", "marketplace_listings.approval_status": "pending",
  "marketplace_listings.status": "active", "post_boosts.status": "pending", "reports.status": "pending",
  "user_subscriptions.status": "active",
};
const DECIMAL = /price|amount|accuracy|percent|rating_avg/;
const tables = [], fks = [], uniques = [];
for (const block of body.split(/\n      (?=\w+: \{\n        Row)/).slice(1)) {
  const table = block.match(/^\w+/)[0];
  if (table === "spatial_ref_sys") continue;
  const row = block.split("Row: {")[1].split("\n        }")[0];
  const insert = block.split("Insert: {")[1].split("\n        }")[0];
  const cols = [...row.matchAll(/^\s+(\w+): (.+)$/gm)].map(([, name, type]) => {
    const nullable = type.includes("| null") || (type === "unknown" && !(table === "user_locations"));
    const optional = new RegExp(`\\b${name}\\?:`).test(insert);
    let sql;
    if (type.includes("Enums")) sql = "subscription_status";
    else if (type === "unknown") sql = "geography(Point)";
    else if (type.startsWith("boolean")) sql = "boolean";
    else if (type.startsWith("Json")) sql = "jsonb";
    else if (type.startsWith("number")) sql = DECIMAL.test(name) ? "numeric" : "integer";
    else if (/_at$|_until$|^last_read$/.test(name)) sql = "timestamptz";
    else if (name === "birth_date") sql = "date";
    else if (name === "approved_by" || name === "id" || (/_id$/.test(name) && !["transaction_id"].includes(name))) sql = "uuid";
    else sql = "text";
    let def = "";
    if (name === "id") def = table === "boost_pricing" ? "" : " DEFAULT gen_random_uuid()";
    else if (optional && sql === "timestamptz" && /^(created|updated|joined|followed|viewed)_at$/.test(name)) def = " DEFAULT now()";
    else if (optional && sql === "boolean") def = ` DEFAULT ${name === "is_active"}`;
    else if (optional && /count$|^position$/.test(name)) def = " DEFAULT 0";
    else if (optional && sql === "jsonb") def = ` DEFAULT '${/media|images|interests/.test(name) ? "[]" : "{}"}'`;
    else if (optional && TEXT_DEFAULTS[`${table}.${name}`]) def = ` DEFAULT '${TEXT_DEFAULTS[`${table}.${name}`]}'`;
    if (name === "id" && table === "boost_pricing") sql = "serial";
    const pk = name === "id" ? " PRIMARY KEY" : "";
    return `  "${name}" ${sql}${pk}${nullable || pk ? "" : " NOT NULL"}${def}`;
  });
  tables.push(`CREATE TABLE public.${table} (\n${cols.join(",\n")}\n);`);
  if (/\bupdated_at:/.test(row))
    tables.push(`CREATE TRIGGER update_${table}_updated_at BEFORE UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();`);
  for (const m of block.matchAll(/foreignKeyName: "(\w+)"\s+columns: \["(\w+)"\]\s+isOneToOne: (\w+)\s+referencedRelation: "(\w+)"\s+referencedColumns: \["(\w+)"\]/g)) {
    const [, fk, col, one, ref, refCol] = m;
    const nullable = new RegExp(`\\b${col}: [^\\n]*null`).test(row);
    fks.push(`ALTER TABLE public.${table} ADD CONSTRAINT ${fk} FOREIGN KEY (${col}) REFERENCES public.${ref}(${refCol}) ON DELETE ${nullable ? "SET NULL" : "CASCADE"};`);
    fks.push(`CREATE INDEX ON public.${table} (${col});`);
    if (one === "true") uniques.push(`ALTER TABLE public.${table} ADD UNIQUE (${col});`);
  }
}
fs.writeFileSync(path.join(__dirname, "init/10-core.sql"), [
  "CREATE TYPE subscription_status AS ENUM ('active','pending','past_due','cancelled','expired');",
  "CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;",
  ...tables, ...fks, ...uniques,
  "ALTER TABLE public.users ADD UNIQUE (email);",
  "ALTER TABLE public.users ADD UNIQUE (username);",
  "ALTER TABLE public.friendships ADD UNIQUE (requester_id, addressee_id);",
].join("\n") + "\n");
