import { AdminShell } from "@/components/admin/AdminShell";

export const metadata = {
  title: "Society Admin — SocietyBook",
  description: "Housing society operations, flats, staff, and accounting console.",
};

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AdminShell>{children}</AdminShell>;
}
