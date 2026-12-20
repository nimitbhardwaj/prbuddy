import { Dialog } from '~/components/dialog';
import { Button } from '~/components/ui';

export function ConsentDialog({ open, answer }: { open: boolean; answer: (yes: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && answer(false)} title="Send code to your agent?">
      <p className="text-sm text-muted">
        prbuddy sends code from this repo (the diff, files the agent reads, your questions) to your agent's model
        provider, using your own agent login and settings. You're asked once per repo.
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => answer(true)}>
          Agree
        </Button>
      </div>
    </Dialog>
  );
}
