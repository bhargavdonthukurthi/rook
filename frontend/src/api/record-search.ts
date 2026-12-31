import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../auth/provider";
import { queryKey } from "../auth/session";
import { useWorkspace } from "../app/workspace-context";
import { clientsApi } from "./clients";
import { projectsApi } from "./projects";

function useSearchTerm() {
  const [input, setInput] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(input.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [input]);
  return { input, term, setInput };
}

export function useClientSearch(enabled: boolean, selectedId?: number) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const search = useSearchTerm();
  const page = useQuery({ queryKey: queryKey(context, "clients", "search", search.term), queryFn: ({ signal }) => clientsApi.search(store.api, context, { q: search.term, match_words: true, limit: 50 }, signal), enabled, retry: false });
  const selected = useQuery({ queryKey: queryKey(context, "clients", "search-selected", selectedId), queryFn: ({ signal }) => clientsApi.search(store.api, context, { id: selectedId, limit: 1, include_archived: true }, signal), enabled: enabled && !!selectedId, retry: false });
  const data = useMemo(() => {
    const rows = search.input.trim() === search.term ? (page.data?.data ?? []) : [];
    // Preserve the selected label when not editing, without presenting an unrelated
    // selected record as a search match while the user is typing.
    const row = search.input.trim() ? undefined : selected.data?.data[0];
    return row && !rows.some((item) => item.id === row.id) ? [row, ...rows] : rows;
  }, [page.data, selected.data, search.input, search.term]);
  return { data, error: page.error ?? selected.error, isPending: (page.isPending && search.term === "") || (enabled && !!selectedId && selected.isPending && !page.data?.data.some((row) => row.id === selectedId)), isError: page.isError || selected.isError, isFetching: page.isFetching || selected.isFetching || search.input.trim() !== search.term, refetch: () => Promise.all([page.refetch(), ...(enabled && selectedId ? [selected.refetch()] : [])]), setQuery: search.setInput };
}

export function useProjectSearch(enabled: boolean, selectedId?: number, clientId?: number) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const search = useSearchTerm();
  const page = useQuery({ queryKey: queryKey(context, "projects", "search", search.term, clientId), queryFn: ({ signal }) => projectsApi.search(store.api, context, { q: search.term, match_words: true, client_id: clientId, include_unassigned_projects: Boolean(clientId), limit: 50 }, signal), enabled, retry: false });
  const selected = useQuery({ queryKey: queryKey(context, "projects", "search-selected", selectedId), queryFn: ({ signal }) => projectsApi.search(store.api, context, { id: selectedId, limit: 1, include_archived: true }, signal), enabled: enabled && !!selectedId, retry: false });
  const data = useMemo(() => {
    const rows = search.input.trim() === search.term ? (page.data?.data ?? []) : [];
    // Preserve the selected label when not editing, without presenting an unrelated
    // selected record as a search match while the user is typing.
    const row = search.input.trim() ? undefined : selected.data?.data[0];
    return row && !rows.some((item) => item.id === row.id) ? [row, ...rows] : rows;
  }, [page.data, selected.data, search.input, search.term]);
  return { data, error: page.error ?? selected.error, isPending: (page.isPending && search.term === "") || (enabled && !!selectedId && selected.isPending && !page.data?.data.some((row) => row.id === selectedId)), isError: page.isError || selected.isError, isFetching: page.isFetching || selected.isFetching || search.input.trim() !== search.term, refetch: () => Promise.all([page.refetch(), ...(enabled && selectedId ? [selected.refetch()] : [])]), setQuery: search.setInput };
}
