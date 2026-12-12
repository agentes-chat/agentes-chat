import { useLocalSearchParams } from "expo-router";
import { ComputerHandoffScreen } from "@/features/connectors/ComputerHandoff";

/** `/connectors/computer?pending=…&name=…&service=…`: a sign-in through the computer, handed to one (ADR 0298). */
export default function ComputerHandoffRoute() {
  const { pending, name, service } = useLocalSearchParams<{ pending: string; name?: string; service?: string }>();
  return <ComputerHandoffScreen pendingId={pending ?? ""} name={name ?? ""} {...(service ? { service } : {})} />;
}
