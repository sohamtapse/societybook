import { requireAuth } from "@/lib/auth/context";

export async function GET() {
  try {
    const user = await requireAuth();
    return Response.json({
      user: {
        ...user,
        permissions: user.permissions ? Array.from(user.permissions) : [],
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unauthorized";
    return Response.json({ user: null, error: message }, { status: 401 });
  }
}

