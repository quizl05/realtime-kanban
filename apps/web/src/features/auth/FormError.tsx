export function FormError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-group border border-danger/45 bg-danger/12 px-3 py-2.5 text-sm text-danger-soft"
    >
      {message}
    </p>
  );
}
