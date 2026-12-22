// The small picture at the start of a tool call's row in the steps, chosen by
// the call's tool so the job shows at a glance: a magnifier for a search, a
// terminal for a command. A tool not listed here (a new one, or one this page
// doesn't know yet) gets the wrench, so adding a tool never needs this file.

import type { SvgIconComponent } from "@mui/icons-material";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AssignmentIndOutlinedIcon from "@mui/icons-material/AssignmentIndOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import ChecklistOutlinedIcon from "@mui/icons-material/ChecklistOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import HelpOutlineOutlinedIcon from "@mui/icons-material/HelpOutlineOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import LanguageOutlinedIcon from "@mui/icons-material/LanguageOutlined";
import LightbulbOutlinedIcon from "@mui/icons-material/LightbulbOutlined";
import MenuBookOutlinedIcon from "@mui/icons-material/MenuBookOutlined";
import PhotoCameraOutlinedIcon from "@mui/icons-material/PhotoCameraOutlined";
import PlaylistAddCheckOutlinedIcon from "@mui/icons-material/PlaylistAddCheckOutlined";
import PsychologyOutlinedIcon from "@mui/icons-material/PsychologyOutlined";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import SummarizeOutlinedIcon from "@mui/icons-material/SummarizeOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import TravelExploreOutlinedIcon from "@mui/icons-material/TravelExploreOutlined";
import WebOutlinedIcon from "@mui/icons-material/WebOutlined";

// One entry per tool the server registers (backend/tools, backend/work,
// backend/prompt/skills.ts), grouped by job.
const TOOL_ICONS: Record<string, SvgIconComponent> = {
  list_directory: FolderOpenOutlinedIcon,
  read_file: DescriptionOutlinedIcon,
  find_files: SearchOutlinedIcon,
  grep: SearchOutlinedIcon,
  locate_path: FolderOpenOutlinedIcon,
  write_file: EditOutlinedIcon,
  edit_file: EditOutlinedIcon,
  run_command: TerminalOutlinedIcon,
  start_job: TerminalOutlinedIcon,
  read_job: TerminalOutlinedIcon,
  stop_job: TerminalOutlinedIcon,
  web_search: TravelExploreOutlinedIcon,
  fetch_url: LanguageOutlinedIcon,
  inspect_page: WebOutlinedIcon,
  page_screenshot: PhotoCameraOutlinedIcon,
  read_image: ImageOutlinedIcon,
  create_plan: ChecklistOutlinedIcon,
  write_plan_steps: ChecklistOutlinedIcon,
  report_step_verdict: FactCheckOutlinedIcon,
  report_step_check: FactCheckOutlinedIcon,
  ask_step_question: HelpOutlineOutlinedIcon,
  report_step_result: FactCheckOutlinedIcon,
  add_todo: PlaylistAddCheckOutlinedIcon,
  list_todos: PlaylistAddCheckOutlinedIcon,
  complete_todo: PlaylistAddCheckOutlinedIcon,
  add_idea: LightbulbOutlinedIcon,
  add_action_item: AssignmentIndOutlinedIcon,
  read_plan_results: SummarizeOutlinedIcon,
  summarize_plan_results: SummarizeOutlinedIcon,
  load_skill: MenuBookOutlinedIcon,
  create_worktree: AccountTreeOutlinedIcon,
  remove_worktree: AccountTreeOutlinedIcon,
  read_thinking: PsychologyOutlinedIcon,
};

export function toolCallIcon(name: string): SvgIconComponent {
  return Object.hasOwn(TOOL_ICONS, name) ? TOOL_ICONS[name] : BuildOutlinedIcon;
}
