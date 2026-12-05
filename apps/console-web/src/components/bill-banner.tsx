import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { BillingApi, type BillRestriction, RealtimeEventType } from "common";

import { useRealtime } from "../helpers/realtime";

import "./bill-banner.css";

//-- A bill unpaid past its due date: agents are stopped and the company is read-only until it's paid
export function BillBanner() {
    const navigator = useNavigator();
    const [restriction, setRestriction] = useState<Partial<BillRestriction>>();

    const load = async () => setRestriction((await getAPI(BillingApi).getRestriction()) || undefined);
    useEffect(() => {
        void load();
    }, []);
    useRealtime([RealtimeEventType.RESTRICTION, RealtimeEventType.BILLS], () => void load());

    if (!restriction?.billId) return null;
    return (
        <div className="bill-banner" role="alert">
            <span><Tlt id="billing.restricted" data={{ number: String(restriction.number) }} /></span>
            <button type="button" onClick={() => navigator.navigate(`/billing/${restriction.billId}`)}><Tlt id="billing.restrictedPay" /></button>
        </div>
    );
}
