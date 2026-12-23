"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { AnimatePresence, motion } from "framer-motion";
import { overlayFade, popIn } from "@/lib/motion";
import { cn } from "@/lib/utils";
import {
  Map as MapIcon,
  ListChecks,
  MessageSquare,
  Wallet,
  CalendarDays,
  Search,
  Plus,
} from "lucide-react";

export function CommandPalette() {
  const [open, setOpen] = React.useState(false);
  const router = useRouter();

  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const go = (path: string) => {
    setOpen(false);
    router.push(path);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={overlayFade}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="fixed inset-0 z-[100] flex items-start justify-center bg-bg-base/70 backdrop-blur-sm pt-[12vh]"
          onClick={() => setOpen(false)}
        >
          <motion.div
            variants={popIn}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="surface-float w-full max-w-lg rounded-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <Command className="rounded-lg" loop>
              <Command.Input
                autoFocus
                placeholder="Type a command or search…"
                className={cn(
                  "w-full border-b border-line bg-transparent px-4 py-3 font-sans text-sm text-text",
                  "placeholder:text-text-dim focus:outline-none"
                )}
              />
              <Command.List className="max-h-[60vh] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-6 text-center text-xs text-text-dim">No results.</Command.Empty>
                <Command.Group heading="Go to" className="px-1 py-1 text-[10px] uppercase tracking-[.16em] text-text-dim">
                  <Item onSelect={() => go("/map")} icon={<MapIcon className="h-3.5 w-3.5" />}>Map</Item>
                  <Item onSelect={() => go("/tasks")} icon={<ListChecks className="h-3.5 w-3.5" />}>Tasks</Item>
                  <Item onSelect={() => go("/calendar")} icon={<CalendarDays className="h-3.5 w-3.5" />}>Calendar</Item>
                  <Item onSelect={() => go("/budget")} icon={<Wallet className="h-3.5 w-3.5" />}>Budget</Item>
                  <Item onSelect={() => go("/chat")} icon={<MessageSquare className="h-3.5 w-3.5" />}>Chat</Item>
                  <Item onSelect={() => go("/research")} icon={<Search className="h-3.5 w-3.5" />}>Research</Item>
                </Command.Group>
                <Command.Group heading="Quick add" className="px-1 py-1 text-[10px] uppercase tracking-[.16em] text-text-dim">
                  <Item
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onSelect={() => {
                      setOpen(false);
                      window.dispatchEvent(new CustomEvent("gp:focus-add-location"));
                      router.push("/map");
                    }}
                  >
                    Add location to map
                  </Item>
                  <Item
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onSelect={() => {
                      setOpen(false);
                      window.dispatchEvent(new CustomEvent("gp:focus-task-add"));
                      router.push("/tasks");
                    }}
                  >
                    Add task
                  </Item>
                </Command.Group>
              </Command.List>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Item({ children, icon, onSelect }: { children: React.ReactNode; icon?: React.ReactNode; onSelect: () => void }) {
  return (
    <Command.Item
      onSelect={onSelect}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm",
        "text-text-muted aria-selected:bg-line aria-selected:text-accent-cyan"
      )}
    >
      {icon}
      {children}
    </Command.Item>
  );
}
