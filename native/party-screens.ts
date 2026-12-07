import { clipboard } from "starhermit:engine";
import { player, requestSignIn } from "starhermit:platform";
import * as ui from "starhermit:ui";
import { localizedStyle } from "./l10n/font.ts";
import { T } from "./i18n.ts";
import {
  answerPartyInvite, createPartyRoom, invitePartyFriend, joinPartyRoom, leavePartyRoom,
  openPartyRoom, party, startPartyRoom,
} from "./party.ts";

let codeDraft = "";
export function resetPartyDraft(): void { codeDraft = ""; }

function label(text: string, width: number, id?: string): void {
  const widget = ui.style(localizedStyle("sub"), localizedStyle({ text: { align: "center" } }));
  (id ? widget.id(id) : widget).paragraph(text, width);
}

function button(id: string, text: string, action: () => void, disabled = false): void {
  if (ui.style(localizedStyle("btn"), localizedStyle("btn-compact")).id(id).button(text, { disabled })) action();
}

function online(width: number): void {
  const signedIn = player();
  if (!signedIn) {
    label(T("Sign in to invite someone into your dish."), width);
    button("party-sign-in", T("starhermit.signIn"), () => { void requestSignIn().catch(() => undefined); });
    return;
  }
  if (party.loading) { label(T("Finding your party…"), width); return; }
  const room = party.room;
  if (!room) {
    button("party-create", T("Create private party"), createPartyRoom, party.busy);
    label(T("Enter a party code"), width);
    const join = () => joinPartyRoom(codeDraft);
    codeDraft = ui.textField("party-code-field", codeDraft, { maxChars: 24, width: Math.min(width, 230) });
    if (ui.submitted("party-code-field")) join();
    button("party-join", T("Join party"), join, !codeDraft.trim() || party.busy);
    for (const invite of party.invites) {
      label(T("Party invitation from {name}", { name: invite.fromUsername }), width);
      ui.row(`party-invite-${invite.id}`, () => {
        button(`party-accept-${invite.id}`, T("Accept invitation"), () => answerPartyInvite(invite.id, true), party.busy);
        button(`party-decline-${invite.id}`, T("Decline"), () => answerPartyInvite(invite.id, false), party.busy);
      }, { spacing: 6, width, justify: "center", wrap: true });
    }
    return;
  }
  const host = room.hostUserId === signedIn.userId;
  const seats = room.participants.filter(p => !p.isAi);
  const n = seats.length;
  label(T("{n}/2 players ready", { n }), width, "party-roster");
  for (const seat of seats) label(seat.displayName || seat.username, width, `party-seat-${seat.id}`);
  if (party.connecting) { label(T("Connecting to the shared dish…"), width); return; }
  if (room.joinCode) {
    const code = room.joinCode;
    label(T("Party code: {code}", { code }), width, "party-share-code");
    button("party-copy", T("Copy party code"), () => {
      try { clipboard.writeText(code); party.notice = "copied"; }
      catch { party.notice = "failed"; }
    });
  }
  if (host && n < 2 && room.status === "open") {
    for (const friend of party.friends.slice(0, 8)) {
      button(`party-friend-${friend.userId}`, T("Invite {name}", { name: friend.username }), () => invitePartyFriend(friend.userId), party.busy);
    }
  }
  if (host && room.status === "lobby") button("party-open", T("Open party"), openPartyRoom, party.busy);
  else if (host) button("party-start", T("Start together"), startPartyRoom, n !== 2 || party.busy);
  else label(T("The host starts the round when both players are ready."), width);
  button("party-leave", T("Leave party"), leavePartyRoom, party.busy);
}

export function drawPartyScreen(width: number): void {
  ui.style(localizedStyle("h2")).id("party-title").heading(T("Party"));
  label(T("Play with a friend in one dish. Collect nutrients and absorb rivals together."), width);
  online(width);
  switch (party.notice) {
    case "failed": label(T("Party unavailable. Try again."), width, "party-notice"); break;
    case "starting": label(T("The shared dish is starting. Try again in a moment."), width); break;
    case "invited": label(T("Party invitation sent."), width); break;
    case "copied": label(T("Party code copied."), width); break;
    default: break;
  }
}
