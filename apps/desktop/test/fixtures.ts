import { Pack } from "@kenning/core";
import { DEFAULT_AI_CONFIG, type AIConfig } from "@kenning/ai";

export const TEST_AI_CONFIG: AIConfig = {
  ...DEFAULT_AI_CONFIG,
  noAiMode: true,
  activeProviderId: null,
};

export function createTestPack(overrides?: Partial<{ id: string; title: string }>): Pack {
  const id = overrides?.id ?? "test-sec-pack";
  const title = overrides?.title ?? "Test Security Pack";
  return Pack.parse({
    id,
    version: "1.0.0",
    title,
    license: "CC-BY-SA-4.0",
    certification: { name: "Test Cert", vendor: "Independent" },
    exams: [
      {
        code: "TST-101",
        title: "Test Exam TST-101",
        blueprint: {
          maxQuestions: 10,
          minutes: 30,
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: true,
          domains: [
            { id: "1", title: "Networking Basics", weight: 0.5 },
            { id: "2", title: "Security Operations", weight: 0.5 },
          ],
        },
        objectives: [
          {
            id: "1.1",
            domainId: "1",
            title: "IP Addressing & Routing",
            summary: "Assign IP addresses and configure routing tables.",
          },
          {
            id: "2.1",
            domainId: "2",
            title: "Incident Containment",
            summary: "Isolate compromised endpoints and preserve logs.",
          },
        ],
      },
    ],
    items: [
      {
        id: "q-1",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["ip", "subnet-mask"],
        difficulty: 0.4,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Which protocol assigns IPv4 addresses dynamically to hosts?",
        choices: [
          { id: "a", text: "DHCP", why: "DHCP leases IPv4 addresses automatically." },
          { id: "b", text: "DNS", why: "DNS resolves hostnames to IP addresses." },
        ],
        answer: "a",
        explanation: "DHCP assigns IP addresses, subnet masks, and default gateways.",
      },
      {
        id: "q-2",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["ip"],
        difficulty: 0.5,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Which protocol maps an IPv4 address to a local MAC address?",
        choices: [
          { id: "a", text: "ARP", why: "ARP resolves IPv4 addresses to Layer 2 MAC addresses." },
          { id: "b", text: "NTP", why: "NTP synchronizes system clocks." },
        ],
        answer: "a",
        explanation: "ARP maps IPv4 addresses to MAC addresses on a local broadcast domain.",
      },
      {
        id: "q-3",
        type: "mcq.single",
        objectives: ["2.1"],
        concepts: ["containment"],
        difficulty: 0.6,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "What should an analyst do first to stop lateral movement from an infected host?",
        choices: [
          { id: "a", text: "Isolate the host from the network", why: "Network isolation stops lateral spread immediately." },
          { id: "b", text: "Reboot the host into BIOS", why: "Rebooting destroys volatile memory evidence." },
        ],
        answer: "a",
        explanation: "Isolate affected hosts quickly while preserving volatile forensic evidence.",
      },
    ],
  });
}
