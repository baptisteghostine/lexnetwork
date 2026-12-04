export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Each page frames itself: sign-in and first run use AuthSplit, the
  // connector's consent page its own plain shell.
  return <div className="min-h-screen bg-background">{children}</div>;
}
