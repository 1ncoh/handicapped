import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { err, ok, toApiError } from "@/lib/api";

// Never cache: the point is to actually hit the database on every call.
export const dynamic = "force-dynamic";

// Called on a schedule by Vercel Cron (see vercel.json) so the Supabase free tier
// doesn't pause the project after ~7 days of inactivity.
// If CRON_SECRET is set in the Vercel project, Vercel sends it as a Bearer token
// and we require it; if it's not set, the endpoint is open (it only reads a row count).
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return err(401, "Unauthorized");
  }

  try {
    const { count, error } = await getSupabaseAdmin()
      .from("players")
      .select("id", { count: "exact", head: true });
    if (error) throw error;
    return ok({ ok: true, players: count, checkedAt: new Date().toISOString() });
  } catch (error) {
    return toApiError(error);
  }
}
