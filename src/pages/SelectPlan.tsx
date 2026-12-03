import React, { useEffect, useRef, useState } from "react";
import { arrayUnion, collection, doc, getDoc, getDocs, increment, setDoc, Timestamp, updateDoc, where, query } from "firebase/firestore";
import { createUserWithEmailAndPassword } from "firebase/auth";
import { useNavigate, useSearchParams } from "react-router-dom";
import { db, auth } from "../../firebase";
import { plans } from "../config/plans";
import api from "../api/axios";

const SelectPlan = () => {
    const signupData = JSON.parse(localStorage.getItem("signupData") || "{}");
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState("");
    const processingRef = useRef(false);

    useEffect(() => {
        const completeSignup = async () => {
            const txnid = searchParams.get("txnid");
            if (!txnid || processingRef.current) return;
            processingRef.current = true;
            setLoading(true);
            try {
                const saved = sessionStorage.getItem("pendingPayUSignup");
                if (!saved) throw new Error("Payment session not found");
                const pending = JSON.parse(saved);
                if (Date.now() - pending.createdAt > 30 * 60 * 1000) throw new Error("Payment session expired");

                const verification = await api.post("/payu/verify", { txnid, proof: pending.proof });
                const payment = verification.data;
                if (payment.userId !== pending.userId || payment.planName !== pending.planName || Number(payment.amount).toFixed(2) !== Number(pending.amount).toFixed(2)) {
                    throw new Error("Payment details mismatch");
                }
                if (!payment.verified || payment.status !== "success") throw new Error("Payment is still pending or failed");

                const credential = await createUserWithEmailAndPassword(auth, pending.signup.email, pending.signup.password);
                const startedAt = new Date();
                const expiresAt = new Date(startedAt);

                expiresAt.setMonth(expiresAt.getMonth() + (pending.planName === "premium" ? 2 : 1));

                const userData = {
                    uid: credential.user.uid,
                    username: pending.signup.name,
                    email: pending.signup.email,
                    phone: pending.signup.phone,
                    referral: pending.signup.referral || null,
                    plan: pending.planName,
                    pricePaid: pending.amount,
                    loginDevices: 1,
                    referredDevices: 0,
                    purchaseAt: Timestamp.fromDate(startedAt),
                    expireAt: Timestamp.fromDate(expiresAt),
                };
                
                await setDoc(doc(db, "users", credential.user.uid), userData);

                if (pending.signup.referral) {
                    const referrer = await getDocs(query(collection(db, "users"), where("phone", "==", pending.signup.referral)));
                    if (!referrer.empty) await updateDoc(referrer.docs[0].ref, { referredDevices: increment(1) });
                }

                const historyRef = doc(db, "transactions", "history");
                const history = await getDoc(historyRef);
                const transactionData = { username: `${pending.signup.name} ${pending.signup.phone}`, amount: pending.amount, date: Timestamp.fromDate(startedAt), plan: pending.planName, status: "success", transactionId: txnid };
                if (history.exists()) await updateDoc(historyRef, { passes: arrayUnion(transactionData) });
                else await setDoc(historyRef, { passes: [transactionData] });

                localStorage.setItem("user", JSON.stringify(userData));
                localStorage.removeItem("signupData");
                sessionStorage.removeItem("pendingPayUSignup");
                setMessage("Account created and plan activated successfully.");
                setSearchParams({}, { replace: true });
                setTimeout(() => navigate("/"), 1500);
            } catch (error: any) {
                console.error("PayU signup verification error:", error);
                setMessage(error.response?.data?.message || error.message || "Unable to complete signup");
                sessionStorage.removeItem("pendingPayUSignup");
                setSearchParams({}, { replace: true });
            } finally {
                setLoading(false);
                processingRef.current = false;
            }
        };
        completeSignup();
    }, [navigate, searchParams, setSearchParams]);

    const startPayment = async (plan: any) => {
        if (!signupData.email || !signupData.password) {
            navigate("/signup&refer");
            return;
        }
        try {
            setLoading(true);
            setMessage("");
            const amount = Math.max(plan.price - (signupData.referral ? 150 : 0), 1);
            const userId = `signup-${signupData.email}`;

            const response = await api.post("/payu/initiate",
                {
                    planName: plan.name,
                    amount,
                    userId,
                    username: signupData.name,
                    email: signupData.email,
                    phone: signupData.phone,
                    flow: "signup",
                    returnPath: "/select-plan",
                });
            const { action, params, proof } = response.data;
            if (!action || !params || !proof) throw new Error("Invalid PayU response");

            sessionStorage.setItem("pendingPayUSignup", JSON.stringify({ proof, planName: plan.name, amount, userId, signup: signupData, createdAt: Date.now() }));

            const form = document.createElement("form");
            form.method = "POST";
            form.action = action;
            form.style.display = "none";
            Object.entries(params).forEach(([key, value]) => {
                const input = document.createElement("input");
                input.type = "hidden";
                input.name = key;
                input.value = String(value ?? "");
                form.appendChild(input);
            });
            document.body.appendChild(form);
            form.submit();
        } catch (error: any) {
            console.error("PayU initiation error:", error);
            setMessage(error.response?.data?.message || error.message || "Unable to initiate payment");
            setLoading(false);
        }
    };

    return (
        <div className="max-w-md mx-auto border flex items-center justify-center flex-col gap-5 py-5">
            {message && <p className="w-full p-4 text-center bg-yellow-100 text-yellow-800 rounded-xl">{message}</p>}
            {plans.map((plan: any) => {
                const price = Math.max(plan.price - (signupData.referral ? 150 : 0), 1);
                return <div key={plan.name} className="card w-full"><div className="pricing-block-content">
                    <p className="pricing-plan capitalize">{plan.name}</p>
                    <div className="price-value"><p className="price-number">₹<span className="price-integer">{price}</span></p></div>
                    {signupData.referral && <p className="text-xs text-green-500">🎉 ₹150 referral discount applied</p>}
                    <div className="pricing-note">{plan.duration}</div>
                    <ul className="check-list">{plan.features.map((feature: any, index: number) => <li key={index} className="check-list-item">{feature.available ? "✔️" : "❌"} {feature.title}</li>)}</ul>
                    <button onClick={() => startPayment(plan)} disabled={loading} className="bg-black text-white py-2 rounded-xl cursor-pointer w-full disabled:opacity-50">{loading ? "Processing..." : `Pay ₹${price}`}</button>
                </div></div>;
            })}
        </div>
    );
};

export default SelectPlan;
