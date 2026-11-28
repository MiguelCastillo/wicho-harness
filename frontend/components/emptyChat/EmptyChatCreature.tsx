import { useState, type ComponentType } from "react";
import EmptyChatAxolotl from "./EmptyChatAxolotl";
import EmptyChatBeaver from "./EmptyChatBeaver";
import EmptyChatBooby from "./EmptyChatBooby";
import EmptyChatChameleon from "./EmptyChatChameleon";
import EmptyChatCrab from "./EmptyChatCrab";
import EmptyChatFlamingo from "./EmptyChatFlamingo";
import EmptyChatHedgehog from "./EmptyChatHedgehog";
import EmptyChatLlama from "./EmptyChatLlama";
import EmptyChatOwl from "./EmptyChatOwl";
import EmptyChatPenguin from "./EmptyChatPenguin";
import EmptyChatPlatypus from "./EmptyChatPlatypus";
import EmptyChatPufferfish from "./EmptyChatPufferfish";
import EmptyChatRedPanda from "./EmptyChatRedPanda";
import EmptyChatRobot from "./EmptyChatRobot";
import EmptyChatSeahorse from "./EmptyChatSeahorse";
import EmptyChatSnail from "./EmptyChatSnail";
import EmptyChatTapir from "./EmptyChatTapir";
import EmptyChatTarsier from "./EmptyChatTarsier";
import EmptyChatWhale from "./EmptyChatWhale";
import { type Creature, pickCreature } from "../../state/suggestions";

const COMPONENTS: Record<Creature, ComponentType> = {
  whale: EmptyChatWhale,
  llama: EmptyChatLlama,
  snail: EmptyChatSnail,
  robot: EmptyChatRobot,
  owl: EmptyChatOwl,
  crab: EmptyChatCrab,
  flamingo: EmptyChatFlamingo,
  penguin: EmptyChatPenguin,
  hedgehog: EmptyChatHedgehog,
  beaver: EmptyChatBeaver,
  axolotl: EmptyChatAxolotl,
  chameleon: EmptyChatChameleon,
  pufferfish: EmptyChatPufferfish,
  booby: EmptyChatBooby,
  tapir: EmptyChatTapir,
  platypus: EmptyChatPlatypus,
  redpanda: EmptyChatRedPanda,
  tarsier: EmptyChatTarsier,
  seahorse: EmptyChatSeahorse,
};

// The creature above the empty chat's message, chosen when the empty screen
// appears: this mounts with it, so typing doesn't reshuffle it.
export default function EmptyChatCreature() {
  const [creature] = useState(() => pickCreature());
  const Creature = COMPONENTS[creature];
  return <Creature />;
}
