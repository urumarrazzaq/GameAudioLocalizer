import { useState } from "react";
import { Plus, Trash2, Check } from "lucide-react";
import type { GameProfile, GlossaryTerm } from "../lib/types";

interface GlossaryViewProps {
  profiles: GameProfile[];
  activeProfileId: string;
  onSelectProfile: (id: string) => void;
  onCreateProfile: (name: string, genre: string) => void;
  onDeleteProfile: (id: string) => void;
  onAddTerm: (profileId: string, term: Omit<GlossaryTerm, "id">) => void;
  onDeleteTerm: (profileId: string, termId: string) => void;
}

export function GlossaryView({
  profiles,
  activeProfileId,
  onSelectProfile,
  onCreateProfile,
  onDeleteProfile,
  onAddTerm,
  onDeleteTerm,
}: GlossaryViewProps) {
  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];

  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileGenre, setNewProfileGenre] = useState("Action RPG");
  const [sourceTerm, setSourceTerm] = useState("");
  const [targetTerm, setTargetTerm] = useState("");
  const [note, setNote] = useState("");

  const handleAddProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProfileName.trim()) return;
    onCreateProfile(newProfileName.trim(), newProfileGenre.trim() || "Game");
    setNewProfileName("");
  };

  const handleAddTerm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProfile || !sourceTerm.trim()) return;
    onAddTerm(activeProfile.id, {
      source: sourceTerm.trim(),
      target: targetTerm.trim() || sourceTerm.trim(),
      note: note.trim() || undefined,
    });
    setSourceTerm("");
    setTargetTerm("");
    setNote("");
  };

  return (
    <div className="max-w-[1160px] mx-auto px-6 py-8 flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-neutral-100">
          Game Glossaries & Profiles
        </h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Lock character names, map callouts, factions, and spell terms so the live interpreter translates them consistently across sessions. Profiles save locally in your browser.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Profiles List */}
        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#14161B] p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
            <h2 className="font-display text-base font-medium text-neutral-100">
              Profiles
            </h2>
            <span className="font-mono text-xs tabular-nums text-neutral-500">
              {profiles.length} saved
            </span>
          </div>

          <div className="flex flex-col divide-y divide-white/[0.06]">
            {profiles.map((profile) => {
              const isSelected = profile.id === activeProfile?.id;
              return (
                <div
                  key={profile.id}
                  className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => onSelectProfile(profile.id)}
                    className="flex-1 text-left flex flex-col gap-0.5 cursor-pointer group"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-sm font-medium transition-colors ${
                          isSelected
                            ? "text-amber-400"
                            : "text-neutral-200 group-hover:text-white"
                        }`}
                      >
                        {profile.name}
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-amber-400" />}
                    </div>
                    <span className="text-xs text-neutral-500">
                      {profile.genre} · {profile.terms.length} terms
                    </span>
                  </button>
                  {profiles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteProfile(profile.id)}
                      aria-label={`Delete ${profile.name}`}
                      className="p-1.5 text-neutral-600 hover:text-red-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleAddProfile}
            className="pt-4 border-t border-white/[0.06] flex flex-col gap-2.5"
          >
            <input
              type="text"
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              placeholder="New game title (e.g., Elden Ring)"
              className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={newProfileGenre}
                onChange={(e) => setNewProfileGenre(e.target.value)}
                placeholder="Genre"
                className="flex-1 min-w-0 bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
              />
              <button
                type="submit"
                disabled={!newProfileName.trim()}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-md bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-40 text-neutral-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
          </form>
        </div>

        {/* Terms Table */}
        <div className="lg:col-span-8 rounded-lg border border-white/[0.08] bg-[#14161B] p-6 flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-white/[0.06] pb-3">
            <div>
              <h2 className="font-display text-base font-medium text-neutral-100">
                {activeProfile?.name}
              </h2>
              <p className="text-xs text-neutral-500">
                {activeProfile?.genre} · Sent automatically to the live translation engine
              </p>
            </div>
          </div>

          <form
            onSubmit={handleAddTerm}
            className="grid grid-cols-1 sm:grid-cols-12 gap-3 pb-4 border-b border-white/[0.06]"
          >
            <input
              type="text"
              value={sourceTerm}
              onChange={(e) => setSourceTerm(e.target.value)}
              placeholder="Game term (source)"
              className="sm:col-span-4 bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
            />
            <input
              type="text"
              value={targetTerm}
              onChange={(e) => setTargetTerm(e.target.value)}
              placeholder="Keep as / translate to"
              className="sm:col-span-4 bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
            />
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Context note (optional)"
              className="sm:col-span-2 bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
            />
            <button
              type="submit"
              disabled={!sourceTerm.trim()}
              className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-neutral-800 disabled:text-neutral-500 text-neutral-950 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Save Term
            </button>
          </form>

          {activeProfile && activeProfile.terms.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.06] text-xs font-medium text-neutral-500">
                    <th className="py-2.5 pr-4">Original Term</th>
                    <th className="py-2.5 pr-4">Target Translation</th>
                    <th className="py-2.5 pr-4">Context</th>
                    <th className="py-2.5 w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-sm">
                  {activeProfile.terms.map((term) => (
                    <tr key={term.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 pr-4 font-medium text-neutral-100">
                        {term.source}
                      </td>
                      <td className="py-3 pr-4 text-amber-300">
                        {term.target}
                      </td>
                      <td className="py-3 pr-4 text-xs text-neutral-500">
                        {term.note || "—"}
                      </td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          onClick={() => onDeleteTerm(activeProfile.id, term.id)}
                          aria-label={`Remove ${term.source}`}
                          className="p-1.5 text-neutral-600 hover:text-red-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-neutral-500 py-8 text-center">
              No custom terms in this profile yet. Add character names, callouts, or lore phrases above.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
